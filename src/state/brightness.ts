import { Cause, Effect } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import { Brightness, type BrightnessDirection } from "../services/brightness.ts";
import { showOsd } from "./osd.ts";
import { shellRuntime } from "./runtime.ts";

/**
 * Moves the backlight 5% up or down and shows the new level in the OSD. Does nothing on machines
 * without a backlight. Failures go to the journal.
 */
export const stepBrightness = shellRuntime.fn(
  Effect.fn("stepBrightness")(function* (direction: BrightnessDirection, get: Atom.FnContext) {
    const brightness = yield* Brightness;
    const level = yield* brightness
      .step(direction)
      .pipe(
        Effect.catchTag("LogindCallFailed", (error) =>
          Effect.logError("Changing brightness failed", Cause.fail(error)).pipe(Effect.as(null)),
        ),
      );

    if (level === null) {
      return;
    }

    get.set(showOsd, { iconName: "display-brightness-symbolic", level });
  }),
);
