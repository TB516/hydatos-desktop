import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { Logind, type LogindCallFailed } from "./logind.ts";

const BACKLIGHT_DIR = "/sys/class/backlight";
const STEP_FRACTION = 0.05;

// GNOME's order: firmware and platform interfaces know the panel's real range, raw ones may not.
const BACKLIGHT_TYPE_ORDER = ["firmware", "platform", "raw"];

const SysfsInt = Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

/** Which way a brightness key moves the backlight. */
export type BrightnessDirection = "up" | "down";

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
  }
>()("hydatos-shell/Brightness") {
  /** Reads backlights from `backlightDir`, which tests point at a temporary folder. */
  static layerAt(backlightDir: string) {
    return Layer.effect(
      Brightness,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const logind = yield* Logind;

        const readInt = (path: string) =>
          fs.readFileString(path).pipe(Effect.flatMap(Schema.decodeEffect(SysfsInt)));

        const readBacklight: Effect.Effect<Backlight | null> = Effect.gen(function* () {
          if (!(yield* fs.exists(backlightDir))) {
            return null;
          }

          const names = yield* fs.readDirectory(backlightDir);
          const types = yield* Effect.forEach(names, (name) =>
            fs
              .readFileString(`${backlightDir}/${name}/type`)
              .pipe(Effect.map((type) => ({ name, rank: backlightTypeRank(type.trim()) }))),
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

          step: Effect.fn("Brightness.step")(function* (direction: BrightnessDirection) {
            const backlight = yield* readBacklight;

            if (backlight === null) {
              return null;
            }

            const next = steppedBrightness(backlight, direction);

            if (next !== backlight.brightness) {
              yield* logind.setBrightness("backlight", backlight.name, next);
            }

            return next / backlight.maxBrightness;
          }),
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

/**
 * One 5% step, by at least one raw unit so coarse panels still move. Stepping down stops at 1
 * instead of 0, so the keys never turn a laptop panel fully off.
 */
function steppedBrightness(backlight: Backlight, direction: BrightnessDirection): number {
  const step = Math.max(1, Math.round(backlight.maxBrightness * STEP_FRACTION));
  const lowest = backlight.maxBrightness > 1 ? 1 : 0;

  if (direction === "up") {
    return Math.min(backlight.maxBrightness, backlight.brightness + step);
  }

  // A panel that's already below the floor stays where it is rather than brightening.
  return Math.max(Math.min(lowest, backlight.brightness), backlight.brightness - step);
}
