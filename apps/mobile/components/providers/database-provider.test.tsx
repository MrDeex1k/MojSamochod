import { act, render, screen, userEvent, waitFor } from "@testing-library/react-native";
import { useState, type ReactElement } from "react";
import { Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import type { AppDatabase, DatabaseHandle } from "@/infrastructure/database/database";

import { LocalStorageError } from "@/infrastructure/storage/local-storage-bootstrap";

import { DatabaseProvider, useDatabase, useReloadDatabase } from "./database-provider";

const initialMetrics = {
  frame: { height: 852, width: 393, x: 0, y: 0 },
  insets: { bottom: 34, left: 0, right: 0, top: 47 },
};

function renderWithSafeArea(element: ReactElement) {
  return render(<SafeAreaProvider initialMetrics={initialMetrics}>{element}</SafeAreaProvider>);
}

function createDatabaseHandle(): DatabaseHandle {
  return {
    close: jest.fn().mockResolvedValue(undefined),
    database: {} as AppDatabase,
  };
}

describe("DatabaseProvider", () => {
  it("keeps application content hidden while the database is being prepared", async () => {
    let finish!: (handle: DatabaseHandle) => void;
    const initialize = jest.fn(
      () =>
        new Promise<DatabaseHandle>((resolve) => {
          finish = resolve;
        }),
    );

    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Vehicle history</Text>
      </DatabaseProvider>,
    );

    expect(screen.getByRole("progressbar", { name: "Preparing data" })).toBeOnTheScreen();
    expect(screen.queryByText("Vehicle history")).not.toBeOnTheScreen();
    await act(async () => {
      finish(createDatabaseHandle());
    });
  });

  it("renders application content after migrations finish and closes the database on unmount", async () => {
    const handle = createDatabaseHandle();
    const initialize = jest.fn().mockResolvedValue(handle);
    const view = await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Vehicle history</Text>
      </DatabaseProvider>,
    );

    expect(await screen.findByText("Vehicle history")).toBeOnTheScreen();

    await view.unmount();
    await waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  });

  it("shows a recoverable error and retries initialization", async () => {
    const user = userEvent.setup();
    const handle = createDatabaseHandle();
    const initialize = jest
      .fn<Promise<DatabaseHandle>, []>()
      .mockRejectedValueOnce(new Error("Migration failed"))
      .mockResolvedValueOnce(handle);

    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Vehicle history</Text>
      </DatabaseProvider>,
    );

    expect(await screen.findByRole("alert")).toBeOnTheScreen();
    expect(screen.queryByText("Migration failed")).not.toBeOnTheScreen();

    await user.press(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Vehicle history")).toBeOnTheScreen();
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it("closes late initialization without closing a replacement provider's handle", async () => {
    const oldHandle = createDatabaseHandle();
    const newHandle = createDatabaseHandle();
    let finish!: (handle: DatabaseHandle) => void;
    const pending = new Promise<DatabaseHandle>((resolve) => {
      finish = resolve;
    });
    const initialize = jest.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(newHandle);
    const first = await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Old history</Text>
      </DatabaseProvider>,
    );
    await first.unmount();
    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Current history</Text>
      </DatabaseProvider>,
    );
    expect(screen.queryByText("Current history")).not.toBeOnTheScreen();
    await act(async () => {
      finish(oldHandle);
      await pending;
    });
    expect(oldHandle.close).toHaveBeenCalledTimes(1);
    expect(newHandle.close).not.toHaveBeenCalled();
    expect(screen.getByText("Current history")).toBeOnTheScreen();
    expect(screen.queryByRole("alert")).not.toBeOnTheScreen();
  });

  it("ignores an initialization failure from a disposed provider", async () => {
    let fail!: (error: Error) => void;
    const pending = new Promise<DatabaseHandle>((_resolve, reject) => {
      fail = reject;
    });
    const initialize = jest
      .fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(createDatabaseHandle());
    const first = await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Old history</Text>
      </DatabaseProvider>,
    );
    await first.unmount();
    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize}>
        <Text>Current history</Text>
      </DatabaseProvider>,
    );
    await act(async () => {
      fail(new Error("Old initialization failed"));
      await pending.catch(() => undefined);
    });
    expect(await screen.findByText("Current history")).toBeOnTheScreen();
    expect(screen.queryByRole("alert")).not.toBeOnTheScreen();
  });
});

it("recreates stateful services when a provider obtains a replacement database handle", async () => {
  const first = createDatabaseHandle();
  const next = createDatabaseHandle();
  const serviceHandles: AppDatabase[] = [];
  function ServiceConsumer() {
    const database = useDatabase();
    const [service] = useState(() => {
      serviceHandles.push(database);
      return database;
    });
    return <Text>{service === next.database ? "New connection" : "Old connection"}</Text>;
  }
  const initializeFirst = async () => first;
  const initializeNext = async () => next;
  const view = await renderWithSafeArea(
    <DatabaseProvider initialize={initializeFirst}>
      <ServiceConsumer />
    </DatabaseProvider>,
  );
  expect(await screen.findByText("Old connection")).toBeOnTheScreen();
  await view.rerender(
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <DatabaseProvider initialize={initializeNext}>
        <ServiceConsumer />
      </DatabaseProvider>
    </SafeAreaProvider>,
  );
  expect(await screen.findByText("New connection")).toBeOnTheScreen();
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(serviceHandles).toEqual([first.database, next.database]);
});

describe("DatabaseProvider storage failures", () => {
  const failure = (kind: "keys-lost" | "locked") => new LocalStorageError(kind);

  it("asks to unlock the device and retries when storage is locked", async () => {
    const user = userEvent.setup();
    const initialize = jest
      .fn<Promise<DatabaseHandle>, []>()
      .mockRejectedValueOnce(failure("locked"))
      .mockResolvedValueOnce(createDatabaseHandle());
    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize} scheduleErase={jest.fn()}>
        <Text>Vehicle history</Text>
      </DatabaseProvider>,
    );
    expect(await screen.findByText("Unlock your device")).toBeOnTheScreen();
    await user.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Vehicle history")).toBeOnTheScreen();
  });

  it("erases unreadable data only after explicit confirmation", async () => {
    const user = userEvent.setup();
    const scheduleErase = jest.fn();
    const initialize = jest
      .fn<Promise<DatabaseHandle>, []>()
      .mockRejectedValueOnce(failure("keys-lost"))
      .mockResolvedValueOnce(createDatabaseHandle());
    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize} scheduleErase={scheduleErase}>
        <Text>Vehicle history</Text>
      </DatabaseProvider>,
    );
    expect(await screen.findByText("Your data cannot be decrypted")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeOnTheScreen();
    await user.press(screen.getByRole("button", { name: "Erase and start over" }));
    await user.press(screen.getByRole("button", { name: "Cancel" }));
    expect(scheduleErase).not.toHaveBeenCalled();
    expect(initialize).toHaveBeenCalledTimes(1);

    await user.press(screen.getByRole("button", { name: "Erase and start over" }));
    await user.press(screen.getByRole("button", { name: "Erase permanently" }));
    expect(scheduleErase).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Vehicle history")).toBeOnTheScreen();
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it("reopens storage on request from application content", async () => {
    const user = userEvent.setup();
    const first = createDatabaseHandle();
    const initialize = jest
      .fn<Promise<DatabaseHandle>, []>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(createDatabaseHandle());
    function Reload() {
      const reload = useReloadDatabase();
      return <Text onPress={reload}>Reload</Text>;
    }
    await renderWithSafeArea(
      <DatabaseProvider initialize={initialize} scheduleErase={jest.fn()}>
        <Reload />
      </DatabaseProvider>,
    );
    await user.press(await screen.findByText("Reload"));
    expect(await screen.findByText("Reload")).toBeOnTheScreen();
    await waitFor(() => expect(first.close).toHaveBeenCalledTimes(1));
    expect(initialize).toHaveBeenCalledTimes(2);
  });
});
