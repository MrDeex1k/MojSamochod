import { render, screen, userEvent } from "@testing-library/react-native";

jest.mock("expo-router", () => ({ Redirect: () => null, useRouter: () => ({}) }));

jest.mock("@/components/providers/database-provider", () => ({
  ...jest.requireActual("@/components/providers/database-provider"),
  useReloadDatabase: () => jest.fn(),
}));
jest.mock("@/components/providers/application-provider", () => ({
  useApplicationServices: jest.fn(),
}));

jest.mock("@/components/layout/adaptive-workspace", () => ({
  AdaptiveWorkspace: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock("./vehicle-edit-form", () => {
  const { Button, View } = jest.requireActual("react-native");
  return {
    VehicleEditForm: ({ onCancel, onSaved }: { onCancel: () => void; onSaved: () => void }) => (
      <View>
        <Button onPress={onSaved} title="Save mock vehicle" />
        <Button onPress={onCancel} title="Cancel mock vehicle" />
      </View>
    ),
  };
});

import {
  useApplicationServices,
  type ApplicationServices,
} from "@/components/providers/application-provider";
import { calculateFuelConsumption } from "@/domain/refuelling/fuel-consumption";
import { createVehicle } from "@/domain/vehicle/vehicle";

import { VehicleWorkspaceScreen, VehicleWorkspaceView } from "./index";

const now = new Date("2026-09-02T08:00:00.000Z");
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

describe("VehicleWorkspaceView", () => {
  it("opens erase controls even when workspace history cannot be read", async () => {
    const list = jest.fn().mockRejectedValue(new Error("Corrupt history"));
    jest.mocked(useApplicationServices).mockReturnValue({
      historyEntries: { list },
      eraseData: { erase: jest.fn() },
    } as unknown as ApplicationServices);
    await render(<VehicleWorkspaceScreen mode={{ kind: "data-management" }} />);
    expect(screen.getByRole("button", { name: /erase|usuń/i })).toBeOnTheScreen();
    expect(list).not.toHaveBeenCalled();
  });

  it("does not render section tabs inside an editor", async () => {
    await renderView("fuel", { onFuelChanged: jest.fn(), onSaved: jest.fn() });
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Save mock vehicle" })).toBeOnTheScreen();
  });
  it("returns to fuel after saving vehicle configuration opened from fuel", async () => {
    const onFuelChanged = jest.fn();
    const onSaved = jest.fn();
    await renderView("fuel", { onFuelChanged, onSaved });

    await userEvent.press(screen.getByRole("button", { name: "Save mock vehicle" }));

    expect(onFuelChanged).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("returns to history after saving the general vehicle editor", async () => {
    const onFuelChanged = jest.fn();
    const onSaved = jest.fn();
    await renderView("history", { onFuelChanged, onSaved });

    await userEvent.press(screen.getByRole("button", { name: "Save mock vehicle" }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onFuelChanged).not.toHaveBeenCalled();
  });
});

async function renderView(
  returnTo: "fuel" | "history",
  callbacks: Readonly<{
    onFuelChanged: jest.Mock;
    onSaved: jest.Mock;
    onFuel?: jest.Mock;
    onDocuments?: jest.Mock;
  }>,
) {
  await render(
    <VehicleWorkspaceView
      onDataManagement={jest.fn()}
      documents={[]}
      entries={[]}
      mode={{ kind: "vehicle-form", returnTo }}
      onAddDocument={jest.fn()}
      onAddEntry={jest.fn()}
      onAddRefuelling={jest.fn()}
      onCancelFlow={jest.fn()}
      onChooseType={jest.fn()}
      onConfigureFuel={jest.fn()}
      onDocuments={callbacks.onDocuments ?? jest.fn()}
      onDocumentsChanged={jest.fn()}
      onEditDocument={jest.fn()}
      onEditEntry={jest.fn()}
      onEditRefuelling={jest.fn()}
      onEditReminder={jest.fn()}
      onEditVehicle={jest.fn()}
      onFuel={callbacks.onFuel ?? jest.fn()}
      onReminders={jest.fn()}
      onFuelChanged={callbacks.onFuelChanged}
      onSaved={callbacks.onSaved}
      onSelectDocument={jest.fn()}
      onSelectEntry={jest.fn()}
      onSelectRefuelling={jest.fn()}
      photoUri={null}
      refuellingHistory={{ consumption: calculateFuelConsumption([]), refuellings: [] }}
      services={{} as ApplicationServices}
      vehicle={vehicle}
    />,
  );
}

function expectValid<T>(result: { ok: false } | { ok: true; value: T }): T {
  if (!result.ok) throw new Error("Expected a valid vehicle fixture");
  return result.value;
}
