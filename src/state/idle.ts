import { Cause, Duration, Effect, Equal, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Battery } from "../services/battery.ts";
import { Brightness } from "../services/brightness.ts";
import { IdleMonitor } from "../services/idle-monitor.ts";
import { Logind } from "../services/logind.ts";
import { SessionLock } from "../services/session-lock.ts";
import type { IdleProfile, IdleSettings } from "../services/settings/schema.ts";
import { shellRuntime } from "./runtime.ts";
import { moduleEnabled, shellSettings } from "./settings.ts";

const DIM_FRACTION = 0.2;
/** How long suspending waits after the last `sleep` inhibitor goes, for its app to settle. */
const SLEEP_INHIBITOR_GRACE = Duration.minutes(1);

export type { IdleProfile };

/**
 * Dims, locks, turns the screens off and suspends as the user stays idle, with the profile for
 * the current power source, skipping steps set to null. The lock step only locks while `locks`
 * is on, as the lock screen is a module of its own, but still turns the screens off. Input puts
 * the brightness back, and so does switching between AC and battery, which also starts the idle
 * time over. Suspending waits for logind's `sleep` inhibitors to go, then for a grace period.
 * Runs until interrupted.
 */
export const runIdle = Effect.fn("runIdle")(function* (settings: IdleSettings, locks: boolean) {
  const idleMonitor = yield* IdleMonitor;
  const battery = yield* Battery;
  const brightness = yield* Brightness;
  const sessionLock = yield* SessionLock;
  const logind = yield* Logind;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const turnScreensOff = Effect.gen(function* () {
    if (settings.screenOffCommand === null) {
      return;
    }

    const [command, ...args] = settings.screenOffCommand;
    const exitCode = yield* spawner.exitCode(ChildProcess.make(command, args));

    if (exitCode !== 0) {
      yield* Effect.logWarning("The screen off command failed", `exit code ${exitCode}`);
    }
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.logWarning("The screen off command failed to run", Cause.fail(error)),
    ),
  );

  // Done right away when nothing inhibits sleep. Otherwise waits for the inhibitors to go, then
  // for the grace period, and starts that over if one comes back during it. A stream that ends,
  // such as a stub's `Stream.empty`, also finishes `runHead`, so suspend goes ahead.
  const sleepAllowed = logind.sleepInhibited.pipe(
    Stream.zipWithIndex,
    Stream.switchMap(([inhibited, index]) => {
      if (inhibited) {
        return Stream.empty;
      }

      if (index === 0) {
        return Stream.succeed(undefined);
      }

      return Stream.fromEffect(Effect.sleep(SLEEP_INHIBITOR_GRACE));
    }),
    Stream.runHead,
  );

  const dim = Effect.acquireRelease(
    brightness
      .dim(DIM_FRACTION)
      .pipe(
        Effect.catchTag("LogindCallFailed", (error) =>
          Effect.logWarning("Dimming the screen failed", Cause.fail(error)).pipe(Effect.as(null)),
        ),
      ),
    (dimmed) => {
      if (dimmed === null) {
        return Effect.void;
      }

      return brightness
        .restore(dimmed)
        .pipe(
          Effect.catchTag("LogindCallFailed", (error) =>
            Effect.logWarning("Restoring the brightness failed", Cause.fail(error)),
          ),
        );
    },
  );

  // Starts once the compositor reports the user idle for the first step's time, `idleFor`, so
  // each later step waits only for the rest of its time, and runs until the user is back. Pairing
  // dim and restore with acquireRelease guarantees restore runs even if input arrives while the
  // dim call is still in flight.
  const idleSteps = (profile: IdleProfile, idleFor: Duration.Duration) =>
    Effect.gen(function* () {
      if (profile.dimAfter !== null) {
        yield* dim;
      }

      if (profile.lockAfter !== null) {
        yield* Effect.sleep(Duration.subtract(profile.lockAfter, idleFor));

        if (locks) {
          yield* sessionLock.lock;
        }

        // Forked so a slow command never delays suspending.
        yield* Effect.forkScoped(turnScreensOff);
      }

      if (profile.suspendAfter !== null) {
        yield* Effect.sleep(Duration.subtract(profile.suspendAfter, profile.lockAfter ?? idleFor));
        yield* sleepAllowed;
        yield* logind.suspend.pipe(
          Effect.catchTag("LogindCallFailed", (error) =>
            Effect.logWarning("Suspending failed", Cause.fail(error)),
          ),
        );
      }

      return yield* Effect.never;
    }).pipe(Effect.scoped);

  yield* battery.changes.pipe(
    Stream.map((state) => state.onBattery),
    Stream.changes,
    Stream.switchMap((onBattery) => {
      const profile = onBattery ? settings.battery : settings.ac;
      const firstStep = profile.dimAfter ?? profile.lockAfter ?? profile.suspendAfter;

      // With every step off, there's nothing to wait for.
      if (firstStep === null) {
        return Stream.never;
      }

      return idleMonitor
        .watch(firstStep)
        .pipe(
          Stream.switchMap((event) =>
            event === "idled"
              ? Stream.fromEffectDrain(idleSteps(profile, firstStep))
              : Stream.empty,
          ),
        );
    }),
    Stream.runDrain,
  );
});

/** While on, the screen never dims, locks or suspends on its own. Off at each start. */
export const keepAwake = Atom.make(false).pipe(Atom.keepAlive);

// What idle runs with, so other settings changing never starts the idle time over.
const idleConfig = Atom.make((get) => ({
  enabled: get(moduleEnabled("idle")),
  locks: get(moduleEnabled("lockScreen")),
  settings: AsyncResult.getOrElse(
    AsyncResult.map(get(shellSettings), (settings) => settings.idle),
    () => null,
  ),
})).pipe(Atom.withEquality(Equal.equals));

/**
 * Runs the idle steps with the settings' timeouts while mounted and the idle module is on, unless
 * `keepAwake` is on. Turning either off stops them and puts the brightness back, and turning it
 * back on, or changing the idle settings, starts the idle time over. The shell mounts it for good.
 */
export const idleWatcher = shellRuntime.atom((get) => {
  const config = get(idleConfig);

  if (get(keepAwake) || !config.enabled || config.settings === null) {
    return Effect.never;
  }

  return runIdle(config.settings, config.locks);
});
