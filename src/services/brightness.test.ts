import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { expect, test } from "vitest";
import { Brightness } from "./brightness.ts";
import { Logind } from "./logind.ts";

type BrightnessCall = {
  readonly subsystem: string;
  readonly device: string;
  readonly value: number;
};

/**
 * Runs `use` against a Brightness service reading backlights from a temporary folder that
 * `setup` fills in. The test sandbox has no logind on its private system bus, so a stand-in
 * Logind records each SetBrightness call and writes the value the way the kernel would.
 */
async function withBacklights<A>(
  setup: (fs: FileSystem.FileSystem, backlightDir: string) => Effect.Effect<void, unknown>,
  use: (brightness: Brightness["Service"]) => Effect.Effect<A, unknown>,
) {
  const calls: Array<BrightnessCall> = [];

  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const backlightDir = `${root}/backlight`;
    yield* setup(fs, backlightDir);

    const logindLayer = Layer.succeed(
      Logind,
      Logind.of({
        session: Effect.succeed(null),
        lockEvents: Stream.empty,
        setBrightness: (subsystem, device, value) =>
          Effect.gen(function* () {
            calls.push({ subsystem, device, value });
            yield* fs
              .writeFileString(`${backlightDir}/${device}/brightness`, `${value}\n`)
              .pipe(Effect.orDie);
          }),
      }),
    );

    return yield* Brightness.use(use).pipe(
      Effect.provide(Brightness.layerAt(backlightDir).pipe(Layer.provide(logindLayer))),
    );
  });

  const result = await Effect.runPromise(
    program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  return { result, calls };
}

function makeBacklight(
  fs: FileSystem.FileSystem,
  backlightDir: string,
  device: { name: string; type: string; brightness: number; maxBrightness: number },
) {
  const dir = `${backlightDir}/${device.name}`;

  return Effect.gen(function* () {
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(`${dir}/type`, `${device.type}\n`);
    yield* fs.writeFileString(`${dir}/brightness`, `${device.brightness}\n`);
    yield* fs.writeFileString(`${dir}/max_brightness`, `${device.maxBrightness}\n`);
  });
}

const levelAndSteps = (brightness: Brightness["Service"]) =>
  Effect.all([brightness.level, brightness.step("up"), brightness.step("down")]);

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

test("reports no backlight and ignores steps when there is none", async () => {
  const missing = await withBacklights(() => Effect.void, levelAndSteps);
  const empty = await withBacklights(
    (fs, backlightDir) => fs.makeDirectory(backlightDir, { recursive: true }),
    levelAndSteps,
  );

  expect(missing).toEqual({ result: [null, null, null], calls: [] });
  expect(empty).toEqual({ result: [null, null, null], calls: [] });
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
