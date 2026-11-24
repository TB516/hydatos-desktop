import type * as Gdk from "@gtkx/gi/gdk";
import * as GObject from "@gtkx/gi/gobject";
import type * as Gtk from "@gtkx/gi/gtk";
import * as GtkSessionLock from "@gtkx/gi/gtk4sessionlock";
import { Context, Effect, FiberSet, Layer, Stream, SubscriptionRef } from "effect";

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
      const stateRef = yield* SubscriptionRef.make<SessionLockState>(unlockedState);
      const runCallback = yield* FiberSet.makeRuntime<never>();
      const monitorInvalidators = new Map<Gdk.Monitor, bigint>();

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

      const supported = GtkSessionLock.isSupported();
      const instance = supported ? GtkSessionLock.Instance.new() : null;

      if (instance !== null) {
        // Connect once for the layer's lifetime (`GtkSessionLock.Instance` is reusable across locks).
        // Shutdown only disconnects handlers — never calls `unlock()`, so a shell crash stays locked.
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const monitorId = instance.connect("monitor", (monitor) => {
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
            });

            const failedId = instance.connect("failed", () => {
              runCallback(resetUnlocked);
            });

            const unlockedId = instance.connect("unlocked", () => {
              runCallback(resetUnlocked);
            });

            return [monitorId, failedId, unlockedId] as const;
          }),
          (handlerIds) =>
            Effect.sync(() => {
              disconnectMonitorInvalidators();

              for (const id of handlerIds) {
                GObject.signalHandlerDisconnect(instance, id);
              }
            }),
        );
      }

      const lock = Effect.gen(function* () {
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

      const unlock = Effect.sync(() => {
        if (instance === null || !instance.isLocked()) {
          return;
        }

        instance.unlock();
      });

      const assignWindow = (window: Gtk.Window, monitor: Gdk.Monitor) =>
        Effect.sync(() => {
          if (instance === null) {
            return;
          }

          instance.assignWindowToMonitor(window, monitor);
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
