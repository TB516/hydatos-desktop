// A private PipeWire and WirePlumber for tests, with a pretend speaker, headphones and two
// microphones from `pipewire/pipewire.conf`, so audio tests never touch the session's own.

import { Effect, FileSystem, Path, Schedule } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Starts PipeWire and WirePlumber in `runtimeDir` for the current scope, and returns the socket
 * path to connect to. Useful when a test stops and restarts PipeWire at the same socket.
 */
export const privatePipewireIn = Effect.fn("privatePipewireIn")(function* (runtimeDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const fixtures = path.join(import.meta.dirname, "pipewire");
  const configDir = path.join(runtimeDir, "config");

  yield* fs.makeDirectory(path.join(configDir, "wireplumber", "wireplumber.conf.d"), {
    recursive: true,
  });
  yield* fs.copyFile(
    path.join(fixtures, "wireplumber.conf"),
    path.join(configDir, "wireplumber", "wireplumber.conf.d", "test.conf"),
  );

  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    XDG_RUNTIME_DIR: runtimeDir,
    PIPEWIRE_RUNTIME_DIR: runtimeDir,
    XDG_CONFIG_HOME: configDir,
    XDG_STATE_HOME: path.join(runtimeDir, "state"),
  };
  const quiet = { env, stdout: "ignore", stderr: "ignore" } as const;

  yield* spawner.spawn(
    ChildProcess.make("pipewire", ["-c", path.join(fixtures, "pipewire.conf")], quiet),
  );
  yield* fs
    .exists(path.join(runtimeDir, "pipewire-0-manager"))
    .pipe(
      Effect.repeat({ until: (exists) => exists, schedule: Schedule.spaced("20 millis") }),
      Effect.timeout("5 seconds"),
    );
  yield* spawner.spawn(ChildProcess.make("wireplumber", [], quiet));

  return path.join(runtimeDir, "pipewire-0");
});

/**
 * Starts PipeWire and WirePlumber in a temporary runtime folder for the current scope, and
 * returns the socket to connect to. Neither can see real devices or the session bus, and
 * WirePlumber keeps its saved volumes in the temporary folder too.
 */
export const privatePipewire = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  // Unix socket paths stop at 108 bytes, too short for some temporary folders.
  const runtimeDir = yield* fs.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "hydatos-pipewire-",
  });

  return yield* privatePipewireIn(runtimeDir);
});

/** Records from the private microphone for the current scope, like a call app would. */
export const recordMicrophone = Effect.fn("recordMicrophone")(function* (remote: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  yield* spawner.spawn(
    ChildProcess.make("pw-record", ["--target", "test-microphone", "-"], {
      env: { PIPEWIRE_REMOTE: remote },
      extendEnv: true,
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
});
