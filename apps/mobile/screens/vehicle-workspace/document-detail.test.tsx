import { act, render, screen, userEvent, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import type { VehicleDocumentService } from "@/application/documents/vehicle-document-service";
import { repositoryFailure, repositorySuccess } from "@/application/repositories/repository-result";
import { createVehicleDocument } from "@/domain/documents/vehicle-document";
import { managedFileIdFromUuidV7 } from "@/domain/shared/identifiers";
import { createVehicle } from "@/domain/vehicle/vehicle";

import { DocumentDetail } from "./document-detail";

const now = new Date("2026-08-31T08:00:00.000Z");
const vehicle = expectValid(
  createVehicle(
    {
      distanceUnitPreference: "kilometres",
      fuelConsumptionUnitPreference: "litresPer100Kilometres",
      fuelTankCapacityMicrolitres: 60_000_000,
      fuelVolumeUnitPreference: "litres",
      make: "Volvo",
      model: "V60",
    },
    {
      clock: { now: () => now },
      idGenerator: { generate: () => "018f47e2-7b2f-7cc8-98c4-dc0c0c07398f" },
    },
  ),
);
const document = expectValid(
  createVehicleDocument(
    {
      fileReference: managedFileIdFromUuidV7("018f47e2-7b31-7658-b336-34613389d00f"),
      name: "Repair invoice",
      vehicleId: vehicle.id,
    },
    {
      clock: { now: () => now },
      idGenerator: { generate: () => "018f47e2-7b32-7658-b336-34613389d00f" },
    },
  ),
);

describe("DocumentDetail", () => {
  it.each(["unavailable", "corrupt-data", "rejected"] as const)(
    "allows retry after a %s read failure without reporting a missing file",
    async (failure) => {
      const services = service();
      if (failure === "rejected") services.getFile.mockRejectedValueOnce(new Error("Read failed"));
      else services.getFile.mockResolvedValueOnce(repositoryFailure(failure, "test"));
      await renderDocument(services);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Could not read this document. Try again.",
      );
      expect(screen.queryByText("The managed file is unavailable.")).toBeNull();
      let finish: (value: Awaited<ReturnType<VehicleDocumentService["getFile"]>>) => void = () =>
        undefined;
      services.getFile.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await userEvent.press(screen.getByRole("button", { name: "Try again" }));
      expect(screen.getByText("Loading document…")).toBeOnTheScreen();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await act(() =>
        finish(
          repositorySuccess({
            mimeType: "image/png",
            name: "invoice.png",
            uri: "file:///invoice.png",
          }),
        ),
      );
      expect(await screen.findByLabelText("Repair invoice")).toBeOnTheScreen();
      expect(services.getFile).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["null", "not-found"] as const)(
    "reports a genuinely missing file for %s",
    async (missing) => {
      const services = service();
      services.getFile.mockResolvedValueOnce(
        missing === "null" ? repositorySuccess(null) : repositoryFailure("not-found", "test"),
      );
      await renderDocument(services);
      expect(await screen.findByText("The managed file is unavailable.")).toBeOnTheScreen();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    },
  );

  it("renders an image preview without outbound document actions", async () => {
    await render(
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <DocumentDetail
          document={document}
          documents={service()}
          entries={[]}
          onBack={jest.fn()}
          onChanged={jest.fn()}
          onEdit={jest.fn()}
          picker={{ pick: jest.fn() }}
          vehicle={vehicle}
        />
      </SafeAreaProvider>,
    );

    expect(await screen.findByLabelText("Repair invoice")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Export document" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open PDF" })).toBeNull();
  });

  it("never retains the previous image when a tablet selection fails to resolve", async () => {
    const services = service();
    const second = {
      ...document,
      name: "Second invoice",
      fileReference: managedFileIdFromUuidV7("018f47e2-7b39-7658-b336-34613389d00f"),
    };
    let reject: (error: Error) => void = () => undefined;
    const view = (selected: typeof document) => (
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <DocumentDetail
          embedded
          document={selected}
          documents={services}
          entries={[]}
          onBack={jest.fn()}
          onChanged={jest.fn()}
          onEdit={jest.fn()}
          picker={{ pick: jest.fn() }}
          vehicle={vehicle}
        />
      </SafeAreaProvider>
    );
    const rendered = await render(view(document));
    expect(await screen.findByLabelText("Repair invoice")).toBeOnTheScreen();
    services.getFile.mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectPromise) => {
          reject = rejectPromise;
        }),
    );
    await rendered.rerender(view(second));
    expect(screen.queryByLabelText("Repair invoice")).toBeNull();
    expect(screen.queryByLabelText("Second invoice")).toBeNull();
    await act(() => reject(new Error("Missing file")));
    expect(screen.queryByLabelText("Second invoice")).toBeNull();
  });

  it("explains an invalid file size reported during replacement", async () => {
    const services = service();
    const onChanged = jest.fn();
    const replace = jest.fn(async () => repositoryFailure("unsupported", "managedFile.import"));
    await render(
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <DocumentDetail
          document={document}
          documents={Object.assign(services, { replace })}
          entries={[]}
          onBack={jest.fn()}
          onChanged={onChanged}
          onEdit={jest.fn()}
          picker={{
            pick: async () => ({
              kind: "selected",
              document: { mimeType: "image/png", name: "new.png", uri: "file:///new.png" },
            }),
          }}
          vehicle={vehicle}
        />
      </SafeAreaProvider>,
    );
    await userEvent.press(screen.getByRole("button", { name: "Replace file" }));
    expect(await screen.findByText("Choose a non-empty file of at most 20 MiB.")).toBeOnTheScreen();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("deletes metadata and managed content only after confirmation", async () => {
    const services = service();
    const onChanged = jest.fn();
    jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => {
      buttons?.find((button) => button.style === "destructive")?.onPress?.();
    });
    await render(
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <DocumentDetail
          document={document}
          documents={services}
          entries={[]}
          onBack={jest.fn()}
          onChanged={onChanged}
          onEdit={jest.fn()}
          picker={{ pick: jest.fn() }}
          vehicle={vehicle}
        />
      </SafeAreaProvider>,
    );

    await userEvent.press(screen.getByRole("button", { name: "Delete document" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(services.delete).toHaveBeenCalledWith(vehicle.id, document.id);
  });

  it("releases the decrypted view when the document is no longer displayed", async () => {
    const services = service();
    const view = await renderDocument(services);
    await waitFor(() => expect(services.getFile).toHaveBeenCalledTimes(1));

    await view.unmount();

    expect(services.releaseFile).toHaveBeenCalledWith(document);
  });

  it("releases a decrypted view that finishes loading after the document is closed", async () => {
    let finish!: (value: Awaited<ReturnType<VehicleDocumentService["getFile"]>>) => void;
    const services = service();
    services.getFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );

    const view = await renderDocument(services);
    await view.unmount();
    expect(services.releaseFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish(
        repositorySuccess({
          mimeType: "image/png",
          name: "invoice.png",
          uri: "file:///invoice.png",
        }),
      );
    });

    expect(services.releaseFile).toHaveBeenCalledTimes(2);
    expect(services.releaseFile).toHaveBeenLastCalledWith(document);
  });

  it("releases a decrypted view if loading rejects after the document is closed", async () => {
    let fail!: (error: Error) => void;
    const services = service();
    services.getFile.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );

    const view = await renderDocument(services);
    await view.unmount();
    expect(services.releaseFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      fail(new Error("Read failed"));
    });

    expect(services.releaseFile).toHaveBeenCalledTimes(2);
    expect(services.releaseFile).toHaveBeenLastCalledWith(document);
  });
});

function service(): jest.Mocked<VehicleDocumentService> {
  return {
    delete: jest.fn(async () => ({
      ok: true as const,
      value: undefined,
      affectedHistoryEntryIds: [],
    })),
    getFile: jest.fn(async () =>
      repositorySuccess({ mimeType: "image/png", name: "invoice.png", uri: "file:///invoice.png" }),
    ),
    releaseFile: jest.fn(async () => undefined),
  } as unknown as jest.Mocked<VehicleDocumentService>;
}

async function renderDocument(services: VehicleDocumentService) {
  return render(
    <SafeAreaProvider initialMetrics={safeAreaMetrics}>
      <DocumentDetail
        document={document}
        documents={services}
        entries={[]}
        onBack={jest.fn()}
        onChanged={jest.fn()}
        onEdit={jest.fn()}
        picker={{ pick: jest.fn() }}
        vehicle={vehicle}
      />
    </SafeAreaProvider>,
  );
}

function expectValid<T>(result: { ok: false } | { ok: true; value: T }): T {
  if (!result.ok) throw new Error("Expected a valid fixture");
  return result.value;
}

const safeAreaMetrics = {
  frame: { height: 844, width: 390, x: 0, y: 0 },
  insets: { bottom: 0, left: 0, right: 0, top: 0 },
};
