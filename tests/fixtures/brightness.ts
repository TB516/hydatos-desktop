// Test fixtures for code that changes the backlight: a pretend `/sys/class/backlight` in a
// temporary folder, and a stand-in Logind.

import { Effect, Queue, Stream } from "effect";
import type { FileSystem } from "effect";
import { Logind } from "../../src/services/logind.ts";

/** A call the stand-in Logind received. */
export type LogindCall =
  | { readonly subsystem: string; readonly device: string; readonly value: number }
  | "suspend"
  | "reboot"
  | "powerOff"
  | "logout";

/** Adds a backlight device folder under `backlightDir`, like `/sys/class/backlight/<name>`. */
export function makeBacklight(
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

/**
 * The test sandbox has no logind on its private system bus, so this stand-in offers each call
 * to `calls`, and writes SetBrightness values under `backlightDir` the way the kernel would.
 * Nothing inhibits sleep unless the test passes its own `sleepInhibited`.
 */
export function standInLogind(
  fs: FileSystem.FileSystem,
  backlightDir: string,
  calls: Queue.Queue<LogindCall>,
  sleepInhibited: Stream.Stream<boolean> = Stream.make(false),
): Logind["Service"] {
  return Logind.of({
    session: Effect.succeed(null),
    lockEvents: Stream.empty,
    lockedHint: Effect.succeed(false),
    setLockedHint: () => Effect.void,
    sleepInhibited,
    setBrightness: (subsystem, device, value) =>
      Effect.gen(function* () {
        yield* fs
          .writeFileString(`${backlightDir}/${device}/brightness`, `${value}\n`)
          .pipe(Effect.orDie);
        yield* Queue.offer(calls, { subsystem, device, value });
      }),
    suspend: Queue.offer(calls, "suspend").pipe(Effect.asVoid),
    reboot: Queue.offer(calls, "reboot").pipe(Effect.asVoid),
    powerOff: Queue.offer(calls, "powerOff").pipe(Effect.asVoid),
    logout: Queue.offer(calls, "logout").pipe(Effect.asVoid),
  });
}
