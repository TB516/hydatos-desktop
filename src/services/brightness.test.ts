import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Queue } from "effect";
import { Brightness } from "./brightness.ts";
import { makeBacklight, standInLogind } from "../../tests/fixtures/brightness.ts";
import type { LogindCall } from "../../tests/fixtures/brightness.ts";
import { Logind } from "./logind.ts";

/**
 * Runs `use` against a Brightness service reading backlights from a temporary folder that
 * `setup` fills in, with the stand-in Logind recording each SetBrightness call.
 */
function withBacklights<A, E1, E2>(
  setup: (fs: FileSystem.FileSystem, backlightDir: string) => Effect.Effect<void, E1>,
  use: (brightness: Brightness["Service"]) => Effect.Effect<A, E2>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const backlightDir = `${root}/backlight`;
    yield* setup(fs, backlightDir);

    const calls = yield* Queue.unbounded<LogindCall>();
    const logindLayer = Layer.succeed(Logind, standInLogind(fs, backlightDir, calls));

    const result = yield* Brightness.use(use).pipe(
      Effect.provide(Brightness.layerAt(backlightDir).pipe(Layer.provide(logindLayer))),
    );

    return { result, calls: yield* Queue.clear(calls) };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
}

const levelAndSteps = (brightness: Brightness["Service"]) =>
  Effect.all([
    brightness.level,
    brightness.step("up"),
    brightness.step("down"),
    brightness.setLevel(0.5),
    brightness.dim(0.2),
  ]);

/** A firmware backlight the shell should prefer, next to a raw one it should leave alone. */
function laptopBacklights(brightness: number) {
  return (fs: FileSystem.FileSystem, backlightDir: string) =>
    Effect.gen(function* () {
      yield* makeBacklight(fs, backlightDir, {
        name: "intel_backlight",
        type: "raw",
        brightness: 50,
        maxBrightness: 100,
      });
      yield* makeBacklight(fs, backlightDir, {
        name: "acpi_video0",
        type: "firmware",
        brightness,
        maxBrightness: 200,
      });
    });
}

it.effect("reports no backlight and ignores steps, levels and dimming when there is none", () =>
  Effect.gen(function* () {
    const missing = yield* withBacklights(() => Effect.void, levelAndSteps);
    const empty = yield* withBacklights(
      (fs, backlightDir) => fs.makeDirectory(backlightDir, { recursive: true }),
      levelAndSteps,
    );

    expect(missing).toEqual({ result: [null, null, null, null, null], calls: [] });
    expect(empty).toEqual({ result: [null, null, null, null, null], calls: [] });
  }),
);

it.effect(
  "steps the preferred backlight 5% down through logind, stopping before it goes dark",
  () =>
    Effect.gen(function* () {
      const { result, calls } = yield* withBacklights(laptopBacklights(3), (brightness) =>
        Effect.all([
          brightness.level,
          brightness.step("down"),
          brightness.step("down"),
          brightness.step("up"),
        ]),
      );

      expect(result).toEqual([0.015, 0.005, 0.005, 0.055]);
      expect(calls).toEqual([
        { subsystem: "backlight", device: "acpi_video0", value: 1 },
        { subsystem: "backlight", device: "acpi_video0", value: 11 },
      ]);
    }),
);

it.effect("steps the backlight up to its maximum and no further", () =>
  Effect.gen(function* () {
    const { result, calls } = yield* withBacklights(laptopBacklights(195), (brightness) =>
      Effect.all([brightness.step("up"), brightness.step("up"), brightness.level]),
    );

    expect(result).toEqual([1, 1, 1]);
    expect(calls).toEqual([{ subsystem: "backlight", device: "acpi_video0", value: 200 }]);
  }),
);

it.effect("sets a level between dark and full, but never turns the panel off", () =>
  Effect.gen(function* () {
    const { result, calls } = yield* withBacklights(laptopBacklights(150), (brightness) =>
      Effect.all([
        brightness.setLevel(0.25),
        brightness.setLevel(0.25),
        brightness.setLevel(-1),
        brightness.setLevel(2),
      ]),
    );

    expect(result).toEqual([0.25, 0.25, 0.005, 1]);
    expect(calls).toEqual([
      { subsystem: "backlight", device: "acpi_video0", value: 50 },
      { subsystem: "backlight", device: "acpi_video0", value: 1 },
      { subsystem: "backlight", device: "acpi_video0", value: 200 },
    ]);
  }),
);

it.effect(
  "dims to a fraction and restores the earlier level, but never brightens a dimmer panel",
  () =>
    Effect.gen(function* () {
      const bright = yield* withBacklights(laptopBacklights(150), (brightness) =>
        Effect.gen(function* () {
          const dimmed = yield* brightness.dim(0.2);

          if (dimmed !== null) {
            yield* brightness.restore(dimmed);
          }

          return dimmed;
        }),
      );
      const alreadyDim = yield* withBacklights(laptopBacklights(30), (brightness) =>
        brightness.dim(0.2),
      );

      expect(bright.calls).toEqual([
        { subsystem: "backlight", device: "acpi_video0", value: 40 },
        { subsystem: "backlight", device: "acpi_video0", value: 150 },
      ]);
      expect(alreadyDim).toEqual({ result: null, calls: [] });
    }),
);

it.effect("keeps a brightness the user picked while dimmed instead of restoring", () =>
  Effect.gen(function* () {
    const { calls } = yield* withBacklights(laptopBacklights(150), (brightness) =>
      Effect.gen(function* () {
        const dimmed = yield* brightness.dim(0.2);
        yield* brightness.step("up");

        if (dimmed !== null) {
          yield* brightness.restore(dimmed);
        }
      }),
    );

    expect(calls).toEqual([
      { subsystem: "backlight", device: "acpi_video0", value: 40 },
      { subsystem: "backlight", device: "acpi_video0", value: 50 },
    ]);
  }),
);

it.effect(
  "serializes concurrent brightness steps so rapid presses don't overwrite each other",
  () =>
    Effect.gen(function* () {
      const { result, calls } = yield* withBacklights(laptopBacklights(100), (brightness) =>
        Effect.all([brightness.step("up"), brightness.step("up"), brightness.step("up")], {
          concurrency: "unbounded",
        }),
      );

      expect(result).toEqual([0.55, 0.6, 0.65]);
      expect(calls).toEqual([
        { subsystem: "backlight", device: "acpi_video0", value: 110 },
        { subsystem: "backlight", device: "acpi_video0", value: 120 },
        { subsystem: "backlight", device: "acpi_video0", value: 130 },
      ]);
    }),
);
