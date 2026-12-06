import { Cause, Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { KeyboardBacklight } from "../services/keyboard-backlight.ts";
import type { KeyboardBacklightState } from "../services/keyboard-backlight.ts";
import { shellRuntime } from "./runtime.ts";

export type { KeyboardBacklightState };

// Remembers the last lit brightness so toggling the backlight off and back on restores it.
const lastLitLevel = Atom.make(1);

/** The keyboard backlight's brightness, updated as it changes. */
export const keyboardBacklightState = shellRuntime.atom(
  Stream.unwrap(KeyboardBacklight.useSync((backlight) => backlight.changes)),
);

const applyLevel = Effect.fnUntraced(function* (level: number) {
  const backlight = yield* KeyboardBacklight;
  yield* backlight
    .setLevel(level)
    .pipe(
      Effect.catchTag("KeyboardBacklightCallFailed", (error) =>
        Effect.logError("Changing the keyboard backlight failed", Cause.fail(error)),
      ),
    );
});

/** Sets the keyboard backlight from 0 (off) to 1 (brightest). Failures go to the journal. */
export const setKeyboardBacklightLevel = shellRuntime.fn(
  Effect.fn("setKeyboardBacklightLevel")(function* (level: number, get: Atom.FnContext) {
    if (level > 0) {
      get.set(lastLitLevel, Math.min(1, level));
    }

    yield* applyLevel(level);
  }),
);

/** Turns the keyboard backlight off, or back on at its last lit level. Failures go to the journal. */
export const toggleKeyboardBacklight = shellRuntime.fn(
  Effect.fn("toggleKeyboardBacklight")(function* (_: void, get: Atom.FnContext) {
    const current = AsyncResult.getOrElse(get(keyboardBacklightState), () => null);

    if (current === null || !current.available) {
      return;
    }

    if (current.level > 0) {
      get.set(lastLitLevel, current.level);
      yield* applyLevel(0);
      return;
    }

    yield* applyLevel(get(lastLitLevel));
  }),
);
