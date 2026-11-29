import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { fakeKeyboardBacklight } from "../../tests/fixtures/keyboard-backlight.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import { KeyboardBacklight } from "./keyboard-backlight.ts";

it.live(
  "reports unavailable without UPower, then sets the backlight in the keyboard's steps and follows its keys",
  () =>
    Effect.gen(function* () {
      const bus = yield* privateBus;

      yield* Effect.gen(function* () {
        const backlight = yield* KeyboardBacklight;
        const nextState = yield* watchStates(backlight.changes);

        const before = yield* nextState(() => true);
        const setWithout = yield* backlight.setLevel(1).pipe(Effect.flip);

        const keyboard = yield* fakeKeyboardBacklight({ brightness: 1, maxBrightness: 3 });
        const started = yield* nextState((state) => state.available);

        // 0.6 of 3 steps rounds to 2.
        yield* backlight.setLevel(0.6);
        const set = yield* nextState((state) => state.level !== started.level);

        yield* keyboard.pressKey(0);
        const pressed = yield* nextState((state) => state.level === 0);

        expect(before).toEqual({ available: false, level: 0, steps: 0 });
        expect(setWithout._tag).toBe("KeyboardBacklightCallFailed");
        expect(started).toEqual({ available: true, level: 1 / 3, steps: 3 });
        expect(set.level).toBe(2 / 3);
        expect(pressed).toEqual({ available: true, level: 0, steps: 3 });
      }).pipe(Effect.provide(KeyboardBacklight.layerOn(bus)));
    }),
);
