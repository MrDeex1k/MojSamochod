import { DatabaseSession } from "@/application/lifecycle/database-session";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { View } from "react-native";

import { Screen } from "@/components/layout/screen";
import { ErrorState } from "@/components/states/error-state";
import { LoadingState } from "@/components/states/loading-state";
import { StateMessage } from "@/components/states/state-message";
import { Button } from "@/components/ui/button";
import {
  initializeDatabase,
  type AppDatabase,
  type DatabaseHandle,
} from "@/infrastructure/database/database";
import { expoStorageFileSystem } from "@/infrastructure/storage/expo-storage-file-system";
import {
  localStorageFailureKind,
  requestErase,
} from "@/infrastructure/storage/local-storage-bootstrap";
import { useAppTranslation } from "@/localization/use-app-translation";

type DatabaseProviderProps = PropsWithChildren<{
  initialize?: () => Promise<DatabaseHandle>;
  /** Schedules a full wipe that the next initialization performs before opening storage. */
  scheduleErase?: () => void;
}>;

type DatabaseState =
  | { status: "loading" }
  | {
      handle: DatabaseHandle;
      session: DatabaseSession<AppDatabase>;
      generation: number;
      status: "ready";
    }
  | { status: "error"; cause: unknown };

const SessionContext = createContext<DatabaseSession<AppDatabase> | null>(null);
const DatabaseContext = createContext<AppDatabase | null>(null);
const ReloadContext = createContext<(() => void) | null>(null);

const scheduleLocalErase = () => requestErase(expoStorageFileSystem);

export function DatabaseProvider({
  children,
  initialize = initializeDatabase,
  scheduleErase = scheduleLocalErase,
}: DatabaseProviderProps) {
  const { t } = useAppTranslation();
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DatabaseState>({ status: "loading" });
  const [confirmingErase, setConfirmingErase] = useState(false);
  const reload = useCallback(() => {
    setConfirmingErase(false);
    setState({ status: "loading" });
    setAttempt((currentAttempt) => currentAttempt + 1);
  }, []);

  useEffect(() => {
    let disposed = false;
    const session = new DatabaseSession(initialize);

    void session.open().then(
      (handle) => {
        if (disposed) {
          void session.close().catch(() => undefined);
          return;
        }

        setState({ handle, session, generation: ++generation.current, status: "ready" });
      },
      (cause) => {
        void session.close();
        if (!disposed) {
          setState({ status: "error", cause });
        }
      },
    );

    return () => {
      disposed = true;
      void session.close().catch(() => undefined);
    };
  }, [attempt, initialize]);

  if (state.status === "loading") {
    return (
      <Screen contentClassName="items-center justify-center">
        <LoadingState label={t("database.loading")} />
      </Screen>
    );
  }

  if (state.status === "error") {
    const kind = localStorageFailureKind(state.cause);
    if (kind === "keys-lost" && confirmingErase) {
      return (
        <Screen contentClassName="items-center justify-center">
          <View className="w-full max-w-md gap-content">
            <StateMessage
              accessibilityRole="alert"
              description={t("database.keysLostConfirmDescription")}
              title={t("database.keysLostConfirmTitle")}
              tone="danger"
            />
            <Button
              label={t("database.keysLostConfirmAction")}
              onPress={() => {
                try {
                  scheduleErase();
                } catch (cause) {
                  setConfirmingErase(false);
                  setState({ status: "error", cause });
                  return;
                }
                reload();
              }}
              variant="danger"
            />
            <Button
              label={t("common.cancel")}
              onPress={() => setConfirmingErase(false)}
              variant="secondary"
            />
          </View>
        </Screen>
      );
    }
    const message =
      kind === "keys-lost"
        ? {
            actionLabel: t("database.keysLostAction"),
            description: t("database.keysLostDescription"),
            onAction: () => setConfirmingErase(true),
            title: t("database.keysLostTitle"),
          }
        : kind === "locked"
          ? {
              actionLabel: t("database.errorAction"),
              description: t("database.lockedDescription"),
              onAction: reload,
              title: t("database.lockedTitle"),
            }
          : {
              actionLabel: t("database.errorAction"),
              description: t("database.errorDescription"),
              onAction: reload,
              title: t("database.errorTitle"),
            };
    return (
      <Screen contentClassName="items-center justify-center">
        <ErrorState {...message} />
      </Screen>
    );
  }

  return (
    <ReloadContext.Provider value={reload}>
      <DatabaseContext.Provider key={state.generation} value={state.handle.database}>
        <SessionContext.Provider value={state.session}>{children}</SessionContext.Provider>
      </DatabaseContext.Provider>
    </ReloadContext.Provider>
  );
}

/** Closes the current connection and reopens storage, for example after erasing all data. */
export function useReloadDatabase(): () => void {
  const reload = useContext(ReloadContext);
  if (!reload) throw new Error("useReloadDatabase must be used within DatabaseProvider");
  return reload;
}

export function useDatabase(): AppDatabase {
  const database = useContext(DatabaseContext);

  if (!database) {
    throw new Error("useDatabase must be used within DatabaseProvider");
  }

  return database;
}

export function useDatabaseSession(): DatabaseSession<AppDatabase> {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Database session is unavailable");
  return session;
}
