import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer } from "effect";
import { expect, test } from "vitest";
import { Brightness } from "./brightness.ts";
import { type LogindCall, makeBacklight, standInLogind } from "../../tests/fixtures/brightness.ts";
import { Logind } from "./logind.ts";

/**
 * Runs `use` against a Brightness service reading backlights from a temporary folder that
 * `setup` fills in, with the stand-in Logind recording each SetBrightness call.
 */
async function withBacklights<A>(
  setup: (fs: FileSystem.FileSystem, backlightDir: string) => Effect.Effect<void, unknown>,
  use: (brightness: Brightness["Service"]) => Effect.Effect<A, unknown>,
) {
  const calls: Array<LogindCall> = [];

  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const backlightDir = `${root}/backlight`;
    yield* setup(fs, backlightDir);

    const logindLayer = Layer.succeed(Logind, standInLogind(fs, backlightDir, calls));

    return yield* Brightness.use(use).pipe(
      Effect.provide(Brightness.layerAt(backlightDir).pipe(Layer.provide(logindLayer))),
    );
  });

  const result = await Effect.runPromise(
    program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  return { result, calls };
}

const levelAndSteps = (brightness: Brightness["Service"]) =>
  Effect.all([
    brightness.level,
    brightness.step("up"),
    brightness.step("down"),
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

test("reports no backlight and ignores steps and dimming when there is none", async () => {
  const missing = await withBacklights(() => Effect.void, levelAndSteps);
  const empty = await withBacklights(
    (fs, backlightDir) => fs.makeDirectory(backlightDir, { recursive: true }),
    levelAndSteps,
  );

  expect(missing).toEqual({ result: [null, null, null, null], calls: [] });
  expect(empty).toEqual({ result: [null, null, null, null], calls: [] });
});

test("steps the preferred backlight 5% down through logind, stopping before it goes dark", async () => {
  const { result, calls } = await withBacklights(laptopBacklights(3), (brightness) =>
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
});

test("steps the backlight up to its maximum and no further", async () => {
  const { result, calls } = await withBacklights(laptopBacklights(195), (brightness) =>
    Effect.all([brightness.step("up"), brightness.step("up"), brightness.level]),
  );

  expect(result).toEqual([1, 1, 1]);
  expect(calls).toEqual([{ subsystem: "backlight", device: "acpi_video0", value: 200 }]);
});

test("dims to a fraction and restores the earlier level, but never brightens a dimmer panel", async () => {
  const bright = await withBacklights(laptopBacklights(150), (brightness) =>
    Effect.gen(function* () {
      const dimmed = yield* brightness.dim(0.2);

      if (dimmed !== null) {
        yield* brightness.restore(dimmed);
      }

      return dimmed;
    }),
  );
  const alreadyDim = await withBacklights(laptopBacklights(30), (brightness) =>
    brightness.dim(0.2),
  );

  expect(bright.calls).toEqual([
    { subsystem: "backlight", device: "acpi_video0", value: 40 },
    { subsystem: "backlight", device: "acpi_video0", value: 150 },
  ]);
  expect(alreadyDim).toEqual({ result: null, calls: [] });
});

test("keeps a brightness the user picked while dimmed instead of restoring", async () => {
  const { calls } = await withBacklights(laptopBacklights(150), (brightness) =>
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
});
