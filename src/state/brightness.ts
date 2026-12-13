import { Cause, Effect } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import { Brightness } from "../services/brightness.ts";
import type { BrightnessDirection } from "../services/brightness.ts";
import type { LogindCallFailed } from "../services/logind.ts";
import { showOsd } from "./osd.ts";
import { shellRuntime } from "./runtime.ts";

/**
 * The backlight's brightness from 0 to 1, or null on machines without a backlight. sysfs sends
 * no changes, so it's read when first used and again after each change the shell makes.
 */
export const brightnessLevel = shellRuntime.atom(Brightness.use((brightness) => brightness.level));

/** Runs a backlight change, logging failures to the journal, and reads the new level after. */
const changeBrightness = Effect.fnUntraced(function* (
  change: Effect.Effect<number | null, LogindCallFailed>,
  get: Atom.FnContext,
) {
  const level = yield* change.pipe(
    Effect.catchTag("LogindCallFailed", (error) =>
      Effect.logError("Changing brightness failed", Cause.fail(error)).pipe(Effect.as(null)),
    ),
  );

  if (level !== null) {
    get.refresh(brightnessLevel);
  }

  return level;
});

/**
 * Moves the backlight 5% up or down and shows the new level in the OSD. Does nothing on machines
 * without a backlight. Runs concurrently so rapid key repeats queue on `Brightness`'s serializer
 * instead of cancelling each other. Failures go to the journal.
 */
export const stepBrightness = shellRuntime.fn(
  Effect.fn("stepBrightness")(function* (direction: BrightnessDirection, get: Atom.FnContext) {
    const brightness = yield* Brightness;
    const level = yield* changeBrightness(brightness.step(direction), get);

    if (level === null) {
      return;
    }

    get.set(showOsd, { kind: "brightness", iconName: "display-brightness-symbolic", level });
  }),
  { concurrent: true },
);

/**
 * Sets the backlight to a level from 0 to 1, without an OSD since the slider shows it. Does
 * nothing on machines without a backlight. Failures go to the journal.
 */
export const setBrightnessLevel = shellRuntime.fn(
  Effect.fn("setBrightnessLevel")(function* (fraction: number, get: Atom.FnContext) {
    const brightness = yield* Brightness;
    yield* changeBrightness(brightness.setLevel(fraction), get);
  }),
);
