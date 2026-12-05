import { Cause, Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { Logind, type LogindCallFailed } from "../services/logind.ts";
import { shellRuntime } from "./runtime.ts";

/** What the power menu can do to the machine or the session. */
export type PowerAction = "suspend" | "restart" | "power-off" | "log-out";

/** The power actions that ask first, since they end the session. */
export type ConfirmablePowerAction = Exclude<PowerAction, "suspend">;

/** A power action waiting in the confirmation dialog, and how long until it runs anyway. */
export type PowerConfirmation = {
  readonly action: ConfirmablePowerAction;
  readonly secondsLeft: number;
};

// GNOME's end-session dialog also waits a minute.
const CONFIRMATION_SECONDS = 60;

const logindCalls = {
  suspend: (logind) => logind.suspend,
  restart: (logind) => logind.reboot,
  "power-off": (logind) => logind.powerOff,
  "log-out": (logind) => logind.logout,
} satisfies Record<
  PowerAction,
  (logind: Logind["Service"]) => Effect.Effect<void, LogindCallFailed>
>;

const callLogind = Effect.fnUntraced(function* (action: PowerAction) {
  const logind = yield* Logind;
  yield* logindCalls[action](logind).pipe(
    Effect.catchTag("LogindCallFailed", (error) =>
      Effect.logError("Power action failed", Cause.fail(error)),
    ),
    Effect.annotateLogs({ action }),
  );
});

/**
 * Suspends, restarts or powers off the machine, or logs out, through the `Logind` service.
 * Failures go to the journal. Kept alive because the confirmation dialog unmounts as soon as it
 * starts this, and an unmounted run would be interrupted before its D-Bus call finishes.
 */
export const runPowerAction = shellRuntime
  .fn(
    Effect.fn("runPowerAction")(function* (action: PowerAction) {
      yield* callLogind(action);
    }),
  )
  .pipe(Atom.keepAlive);

/** The power action waiting in the confirmation dialog, or null while none is. */
export const powerConfirmation = Atom.make<PowerConfirmation | null>(null);

/**
 * Asks to confirm a power action that ends the session, like GNOME: the dialog counts down a
 * minute and then runs it anyway. Writing `Atom.Reset` cancels it and closes the dialog. Kept
 * alive because Quick Settings closes as it starts this, and an unmounted run would be
 * interrupted.
 */
export const requestPowerAction = shellRuntime
  .fn(
    Effect.fn("requestPowerAction")(function* (
      action: ConfirmablePowerAction,
      get: Atom.FnContext,
    ) {
      // Cancelling disposes `get`, so closing the dialog goes through the registry itself.
      const registry = yield* AtomRegistry.AtomRegistry;

      yield* Effect.gen(function* () {
        for (let secondsLeft = CONFIRMATION_SECONDS; secondsLeft > 0; secondsLeft--) {
          get.set(powerConfirmation, { action, secondsLeft });
          yield* Effect.sleep("1 second");
        }
      }).pipe(Effect.ensuring(Effect.sync(() => registry.set(powerConfirmation, null))));

      yield* callLogind(action);
    }),
  )
  .pipe(Atom.keepAlive);
