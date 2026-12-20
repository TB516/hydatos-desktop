import { Context, Effect, FileSystem, Layer, Schema, Semaphore } from "effect";
import { Logind } from "./logind.ts";
import type { LogindCallFailed } from "./logind.ts";

const BACKLIGHT_DIR = "/sys/class/backlight";
const STEP_FRACTION = 0.05;

// GNOME's order: firmware and platform interfaces know the panel's real range, raw ones may not.
const BACKLIGHT_TYPE_ORDER = ["firmware", "platform", "raw"];

const SysfsInt = Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

/** Which way a brightness key moves the backlight. */
export type BrightnessDirection = "up" | "down";

/** What `Brightness.dim` changed, so `Brightness.restore` can undo it. */
export type DimmedBacklight = {
  readonly name: string;
  /** The raw brightness before dimming. */
  readonly previous: number;
  /** The raw brightness `dim` set. */
  readonly dimmed: number;
};

type Backlight = {
  /** The device's folder name, such as `intel_backlight`. */
  readonly name: string;
  readonly brightness: number;
  readonly maxBrightness: number;
};

/**
 * The screen backlight under `/sys/class/backlight`. Machines without one, like most desktop
 * PCs, report `null` and ignore steps, so the service never fails to start.
 */
export class Brightness extends Context.Service<
  Brightness,
  {
    /** The backlight's brightness from 0 to 1, or null when there's no backlight. */
    readonly level: Effect.Effect<number | null>;
    /** Moves the backlight 5% up or down and returns the new level, or null without a backlight. */
    readonly step: (
      direction: BrightnessDirection,
    ) => Effect.Effect<number | null, LogindCallFailed>;
    /**
     * Sets the backlight to `fraction` of its maximum, kept between 0 and 1 and never fully dark.
     * Returns the new level, or null without a backlight.
     */
    readonly setLevel: (fraction: number) => Effect.Effect<number | null, LogindCallFailed>;
    /**
     * Dims the backlight to `fraction` of its maximum, never brightening it and never going
     * dark. Returns what changed, or null when there's no backlight or it's already that dim.
     */
    readonly dim: (fraction: number) => Effect.Effect<DimmedBacklight | null, LogindCallFailed>;
    /**
     * Puts back the brightness from before `dim`, unless the backlight changed since, such as
     * the user pressing a brightness key while dimmed.
     */
    readonly restore: (dimmed: DimmedBacklight) => Effect.Effect<void, LogindCallFailed>;
  }
>()("hydatos-desktop/services/brightness") {
  /** Reads backlights from `backlightDir`, which tests point at a temporary folder. */
  static layerAt(backlightDir: string) {
    return Layer.effect(
      Brightness,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const logind = yield* Logind;
        // Changes read sysfs then write via logind, so they run one at a time or rapid key
        // presses would read the same stale brightness and overwrite each other.
        const controls = yield* Semaphore.make(1);

        const readInt = (path: string) =>
          fs.readFileString(path).pipe(Effect.flatMap(Schema.decodeEffect(SysfsInt)));

        const readBacklight: Effect.Effect<Backlight | null> = Effect.gen(function* () {
          if (!(yield* fs.exists(backlightDir))) {
            return null;
          }

          const names = yield* fs.readDirectory(backlightDir);
          const types = yield* Effect.forEach(
            names,
            (name) =>
              fs
                .readFileString(`${backlightDir}/${name}/type`)
                .pipe(Effect.map((type) => ({ name, rank: backlightTypeRank(type.trim()) }))),
            { concurrency: "unbounded" },
          );
          const preferred = types.toSorted(
            (a, b) => a.rank - b.rank || a.name.localeCompare(b.name),
          )[0];

          if (preferred === undefined) {
            return null;
          }

          const brightness = yield* readInt(`${backlightDir}/${preferred.name}/brightness`);
          const maxBrightness = yield* readInt(`${backlightDir}/${preferred.name}/max_brightness`);

          if (maxBrightness === 0) {
            return null;
          }

          return { name: preferred.name, brightness, maxBrightness };
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Couldn't read the backlight", error).pipe(Effect.as(null)),
          ),
        );

        return Brightness.of({
          level: readBacklight.pipe(
            Effect.map((backlight) => {
              if (backlight === null) {
                return null;
              }

              return backlight.brightness / backlight.maxBrightness;
            }),
          ),

          step: Effect.fn("Brightness.step")(
            function* (direction: BrightnessDirection) {
              const backlight = yield* readBacklight;

              if (backlight === null) {
                return null;
              }

              const next = steppedBrightness(backlight, direction);

              if (next !== backlight.brightness) {
                yield* logind.setBrightness("backlight", backlight.name, next);
              }

              return next / backlight.maxBrightness;
            },
            Effect.uninterruptible,
            Semaphore.withPermit(controls),
          ),

          setLevel: Effect.fn("Brightness.setLevel")(
            function* (fraction: number) {
              if (!Number.isFinite(fraction)) {
                return null;
              }

              const backlight = yield* readBacklight;

              if (backlight === null) {
                return null;
              }

              const next = Math.max(
                lowestBrightness(backlight.maxBrightness),
                Math.round(backlight.maxBrightness * Math.min(1, Math.max(0, fraction))),
              );

              if (next !== backlight.brightness) {
                yield* logind.setBrightness("backlight", backlight.name, next);
              }

              return next / backlight.maxBrightness;
            },
            Effect.uninterruptible,
            Semaphore.withPermit(controls),
          ),

          dim: Effect.fn("Brightness.dim")(
            function* (fraction: number) {
              if (!Number.isFinite(fraction)) {
                return null;
              }

              const backlight = yield* readBacklight;

              if (backlight === null) {
                return null;
              }

              const target = Math.max(
                lowestBrightness(backlight.maxBrightness),
                Math.round(backlight.maxBrightness * fraction),
              );

              if (target >= backlight.brightness) {
                return null;
              }

              yield* logind.setBrightness("backlight", backlight.name, target);
              return { name: backlight.name, previous: backlight.brightness, dimmed: target };
            },
            Effect.uninterruptible,
            Semaphore.withPermit(controls),
          ),

          restore: Effect.fn("Brightness.restore")(
            function* (dimmed: DimmedBacklight) {
              const backlight = yield* readBacklight;

              if (
                backlight === null ||
                backlight.name !== dimmed.name ||
                backlight.brightness !== dimmed.dimmed
              ) {
                return;
              }

              yield* logind.setBrightness("backlight", backlight.name, dimmed.previous);
            },
            Effect.uninterruptible,
            Semaphore.withPermit(controls),
          ),
        });
      }),
    );
  }

  static readonly layer = Brightness.layerAt(BACKLIGHT_DIR);
}

function backlightTypeRank(type: string): number {
  const rank = BACKLIGHT_TYPE_ORDER.indexOf(type);

  if (rank === -1) {
    return BACKLIGHT_TYPE_ORDER.length;
  }

  return rank;
}

/** The dimmest the shell sets a backlight: 1 instead of 0, so it never turns a panel fully off. */
function lowestBrightness(maxBrightness: number): number {
  return maxBrightness > 1 ? 1 : 0;
}

/** One 5% step, by at least one raw unit so coarse panels still move. */
function steppedBrightness(backlight: Backlight, direction: BrightnessDirection): number {
  const step = Math.max(1, Math.round(backlight.maxBrightness * STEP_FRACTION));
  const lowest = lowestBrightness(backlight.maxBrightness);

  if (direction === "up") {
    return Math.min(backlight.maxBrightness, backlight.brightness + step);
  }

  // A panel that's already below the floor stays where it is rather than brightening.
  return Math.max(Math.min(lowest, backlight.brightness), backlight.brightness - step);
}
