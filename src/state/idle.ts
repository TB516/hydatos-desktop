import { Cause, Duration, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Atom from "effect/reactivity/Atom";
import { Battery } from "../services/battery.ts";
import { Brightness } from "../services/brightness.ts";
import { IdleMonitor } from "../services/idle-monitor.ts";
import { Logind } from "../services/logind.ts";
import { SessionLock } from "../services/session-lock.ts";
import { shellRuntime } from "./runtime.ts";

const DIM_FRACTION = 0.2;
/** How long suspending waits after the last `sleep` inhibitor goes, for its app to settle. */
const SLEEP_INHIBITOR_GRACE = Duration.minutes(1);

/** When each idle step happens, counted from the user's last input. */
export type IdleProfile = {
  readonly dimAfter: Duration.Duration;
  readonly lockAfter: Duration.Duration;
  /** Null to never suspend. */
  readonly suspendAfter: Duration.Duration | null;
};

/** How the shell behaves while the user is idle. */
export type IdleSettings = {
  readonly battery: IdleProfile;
  readonly ac: IdleProfile;
  /**
   * Turns the screens off right after locking, like niri's `power-off-monitors` action, since
   * Wayland has no common way to do it. Null skips the step.
   */
  readonly screenOffCommand: readonly [command: string, ...args: Array<string>] | null;
};

/** The built-in idle behavior, until the settings file lands. */
export const defaultIdleSettings: IdleSettings = {
  battery: {
    dimAfter: Duration.minutes(3),
    lockAfter: Duration.minutes(5),
    suspendAfter: Duration.minutes(15),
  },
  ac: {
    dimAfter: Duration.minutes(4),
    lockAfter: Duration.minutes(5),
    suspendAfter: null,
  },
  screenOffCommand: null,
};

/**
 * Dims, locks, turns the screens off and suspends as the user stays idle, with the profile for
 * the current power source. Input puts the brightness back, and so does switching between AC
 * and battery, which also starts the idle time over. Suspending waits for logind's `sleep`
 * inhibitors to go, then for a grace period. Runs until interrupted.
 */
export const runIdle = Effect.fn("runIdle")(function* (settings: IdleSettings) {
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

  // Starts once the compositor reports the user idle for `dimAfter`, and runs until the user is
  // back. Pairing dim and restore with acquireRelease guarantees restore runs even if input
  // arrives while the dim call is still in flight.
  const idleSteps = (profile: IdleProfile) =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        brightness
          .dim(DIM_FRACTION)
          .pipe(
            Effect.catchTag("LogindCallFailed", (error) =>
              Effect.logWarning("Dimming the screen failed", Cause.fail(error)).pipe(
                Effect.as(null),
              ),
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

      yield* Effect.sleep(Duration.subtract(profile.lockAfter, profile.dimAfter));
      yield* sessionLock.lock;
      // Forked so a slow command never delays suspending.
      yield* Effect.forkScoped(turnScreensOff);

      if (profile.suspendAfter !== null) {
        yield* Effect.sleep(Duration.subtract(profile.suspendAfter, profile.lockAfter));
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

      return idleMonitor
        .watch(profile.dimAfter)
        .pipe(
          Stream.switchMap((event) =>
            event === "idled" ? Stream.fromEffectDrain(idleSteps(profile)) : Stream.empty,
          ),
        );
    }),
    Stream.runDrain,
  );
});

/** While on, the screen never dims, locks or suspends on its own. Off at each start. */
export const keepAwake = Atom.make(false).pipe(Atom.keepAlive);

/**
 * Runs the idle steps with the built-in settings while mounted, unless `keepAwake` is on. Turning
 * it on stops them and puts the brightness back, and turning it off starts the idle time over.
 * The shell mounts it for good.
 */
export const idleWatcher = shellRuntime.atom((get) =>
  get(keepAwake) ? Effect.never : runIdle(defaultIdleSettings),
);
