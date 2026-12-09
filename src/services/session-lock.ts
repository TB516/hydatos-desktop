import type * as Gdk from "@gtkx/gi/gdk";
import * as GObject from "@gtkx/gi/gobject";
import type * as Gtk from "@gtkx/gi/gtk";
import type * as GtkSessionLock from "@gtkx/gi/gtk4sessionlock";
import type { Stream } from "effect";
import { Context, Effect, FiberSet, Layer, Scope, SubscriptionRef } from "effect";

/** Current Wayland session-lock state and the monitors that need a lock surface. */
export type SessionLockState = {
  readonly locked: boolean;
  readonly monitors: ReadonlyArray<Gdk.Monitor>;
};

const unlockedState: SessionLockState = { locked: false, monitors: [] };

/** Controls the Wayland `ext-session-lock-v1` session lock via `gtk4-session-lock`. */
export class SessionLock extends Context.Service<
  SessionLock,
  {
    /** Stream of lock state changes and monitors requiring lock surfaces. */
    readonly changes: Stream.Stream<SessionLockState>;
    /** Acquires the session lock across all monitors. */
    readonly lock: Effect.Effect<void>;
    /** Releases the session lock once authentication succeeds. */
    readonly unlock: Effect.Effect<void>;
    /** Binds an unrealized GTK window as the lock surface for `monitor`. */
    readonly assignWindow: (window: Gtk.Window, monitor: Gdk.Monitor) => Effect.Effect<void>;
  }
>()("hydatos-shell/SessionLock") {
  static readonly layer = Layer.effect(
    SessionLock,
    Effect.gen(function* () {
      const scope = yield* Scope.Scope;
      const stateRef = yield* SubscriptionRef.make<SessionLockState>(unlockedState);
      const runCallback = yield* FiberSet.makeRuntime<never>();
      const monitorInvalidators = new Map<Gdk.Monitor, bigint>();
      let currentInstance: GtkSessionLock.Instance | null = null;

      const disconnectMonitorInvalidators = () => {
        for (const [monitor, handlerId] of monitorInvalidators) {
          GObject.signalHandlerDisconnect(monitor, handlerId);
        }

        monitorInvalidators.clear();
      };

      const resetUnlocked = Effect.gen(function* () {
        disconnectMonitorInvalidators();
        yield* SubscriptionRef.set(stateRef, unlockedState);
      });

      // Lazy-load `gtk4-session-lock` on first lock so importing or building the shell runtime in
      // headless logic tests never loads GTK or tries to open a Wayland display. Uninterruptible
      // so signals connected to a new instance always register their finalizer.
      const ensureInstance = yield* Effect.cached(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const gtkSessionLock = yield* Effect.promise(() => import("@gtkx/gi/gtk4sessionlock"));

            if (!gtkSessionLock.isSupported()) {
              return null;
            }

            const instance = gtkSessionLock.Instance.new();
            currentInstance = instance;

            // Connect once for the layer's lifetime (`GtkSessionLock.Instance` is reusable across locks).
            // Shutdown only disconnects handlers — never calls `unlock()`, so a shell crash stays locked.
            const handlerIds = [
              instance.connect("monitor", (monitor) => {
                if (!monitorInvalidators.has(monitor)) {
                  const invalidId = monitor.connect("invalidate", () => {
                    const id = monitorInvalidators.get(monitor);

                    if (id !== undefined) {
                      monitorInvalidators.delete(monitor);
                      GObject.signalHandlerDisconnect(monitor, id);
                    }

                    runCallback(
                      SubscriptionRef.update(stateRef, (state) => ({
                        ...state,
                        monitors: state.monitors.filter((entry) => entry !== monitor),
                      })),
                    );
                  });
                  monitorInvalidators.set(monitor, invalidId);
                }

                runCallback(
                  SubscriptionRef.update(stateRef, (state) => {
                    if (!state.locked || state.monitors.includes(monitor)) {
                      return state;
                    }

                    return { locked: true, monitors: [...state.monitors, monitor] };
                  }),
                );
              }),
              instance.connect("failed", () => {
                runCallback(resetUnlocked);
              }),
              instance.connect("unlocked", () => {
                runCallback(resetUnlocked);
              }),
            ] as const;

            yield* Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                disconnectMonitorInvalidators();

                for (const id of handlerIds) {
                  GObject.signalHandlerDisconnect(instance, id);
                }

                currentInstance = null;
              }),
            );

            return instance;
          }),
        ),
      );

      const lock = Effect.gen(function* () {
        const instance = yield* ensureInstance;

        if (instance === null) {
          yield* Effect.logWarning("Session lock is not supported by this compositor");
          return;
        }

        if (instance.isLocked()) {
          return;
        }

        yield* SubscriptionRef.set(stateRef, { locked: true, monitors: [] });

        if (!instance.lock()) {
          yield* resetUnlocked;
        }
      });

      const unlock = Effect.gen(function* () {
        if (currentInstance === null || !currentInstance.isLocked()) {
          yield* resetUnlocked;
          return;
        }

        currentInstance.unlock();
      });

      const assignWindow = (window: Gtk.Window, monitor: Gdk.Monitor) =>
        Effect.sync(() => {
          if (currentInstance === null) {
            return;
          }

          currentInstance.assignWindowToMonitor(window, monitor);
        });

      return SessionLock.of({
        changes: SubscriptionRef.changes(stateRef),
        lock,
        unlock,
        assignWindow,
      });
    }),
  );
}
