import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Path, Scope, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import {
  privatePipewire,
  privatePipewireIn,
  recordMicrophone,
} from "../../../tests/fixtures/pipewire.ts";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import { Audio } from "./audio.ts";
import type { AudioState } from "./audio.ts";

/**
 * Runs `use` against an Audio service connected to its own private PipeWire, once WirePlumber
 * has picked the test speaker and microphone as the defaults. PipeWire and WirePlumber stop
 * with the test's scope, even when it times out.
 */
function withAudio<A, E>(
  use: (
    audio: Audio["Service"],
    remote: string,
  ) => Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>,
) {
  return Effect.gen(function* () {
    const remote = yield* privatePipewire;

    return yield* Effect.gen(function* () {
      const audio = yield* Audio;
      yield* stateWhere(
        audio,
        (state) => state.speaker?.name === "test-speaker" && state.microphone !== null,
      );
      return yield* use(audio, remote);
    }).pipe(Effect.provide(Audio.layerAt(remote)));
  }).pipe(Effect.provide(NodeServices.layer));
}

/** The first state from `audio.changes` that matches `predicate`. */
function stateWhere(audio: Audio["Service"], predicate: (state: AudioState) => boolean) {
  return audio.changes.pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("5 seconds"),
  );
}

/** Steps the volume, then reads the speaker's volume back from PipeWire. */
function stepAndRead(audio: Audio["Service"], ...args: Parameters<Audio["Service"]["stepVolume"]>) {
  return Effect.gen(function* () {
    yield* audio.stepVolume(...args);
    const state = yield* stateWhere(audio, () => true);
    return state.speaker?.volume;
  });
}

it.live("reports the default speaker and microphone, and every output and input", () =>
  withAudio((audio) =>
    Effect.gen(function* () {
      const state = yield* stateWhere(audio, () => true);

      expect(state).toEqual({
        available: true,
        speaker: expect.objectContaining({
          name: "test-speaker",
          description: "Test Speaker",
          volume: 1,
          muted: false,
        }),
        outputs: [
          expect.objectContaining({ name: "test-headphones", description: "Test Headphones" }),
          expect.objectContaining({ name: "test-speaker", description: "Test Speaker" }),
        ],
        microphone: expect.objectContaining({
          name: "test-microphone",
          description: "Test Microphone",
          muted: false,
        }),
        inputs: [
          expect.objectContaining({
            name: "test-headset-microphone",
            description: "Test Headset Microphone",
          }),
          expect.objectContaining({ name: "test-microphone", description: "Test Microphone" }),
        ],
        privacy: [],
      });
    }),
  ),
);

it.live("steps the volume by 5% between silent and 100%, or by a custom step and limit", () =>
  withAudio((audio) =>
    Effect.gen(function* () {
      const atFull = yield* stepAndRead(audio, "up");
      const lowered = yield* stepAndRead(audio, "down");
      const overamplified = [];

      for (let step = 0; step < 6; step++) {
        overamplified.push(yield* stepAndRead(audio, "up", { step: 0.1, maxVolume: 1.5 }));
      }

      const aboveDefaultLimit = yield* stepAndRead(audio, "up");
      const loweredFromAbove = yield* stepAndRead(audio, "down");

      yield* audio.setVolume(0.03);
      const silent = yield* stepAndRead(audio, "down");

      expect({
        atFull,
        lowered,
        overamplified,
        aboveDefaultLimit,
        loweredFromAbove,
        silent,
      }).toEqual({
        atFull: 1,
        lowered: 0.95,
        overamplified: [1.05, 1.15, 1.25, 1.35, 1.45, 1.5],
        // A volume above the limit, like one another app set, never drops on the way up.
        aboveDefaultLimit: 1.5,
        loweredFromAbove: 1.45,
        silent: 0,
      });
    }),
  ),
);

it.live("mutes the speaker and microphone, and changing either one's volume unmutes it", () =>
  withAudio((audio) =>
    Effect.gen(function* () {
      const speakerMuted = yield* audio.toggleMute;
      const steppedDown = yield* audio.stepVolume("down");
      const micMuted = yield* audio.toggleMicMute;
      const state = yield* stateWhere(audio, (state) => state.microphone?.muted === true);

      yield* audio.setMicVolume(0.5);
      const micChanged = yield* stateWhere(audio, (state) => state.microphone?.volume === 0.5);

      expect({
        speakerMuted: speakerMuted?.muted,
        steppedDown: { volume: state.speaker?.volume, muted: steppedDown?.muted },
        speakerAfterMicMute: state.speaker?.muted,
        micMuted: micMuted?.muted,
        micAfterVolume: micChanged.microphone?.muted,
      }).toEqual({
        speakerMuted: true,
        steppedDown: { volume: 0.95, muted: false },
        speakerAfterMicMute: false,
        micMuted: true,
        micAfterVolume: false,
      });
    }),
  ),
);

it.live("makes another output or input the default", () =>
  withAudio((audio) =>
    Effect.gen(function* () {
      const { outputs, inputs } = yield* stateWhere(audio, () => true);
      const headphones = outputs.find((output) => output.name === "test-headphones");
      const headset = inputs.find((input) => input.name === "test-headset-microphone");

      yield* audio.setDefaultOutput(headphones?.id ?? -1);
      yield* audio.setDefaultInput(headset?.id ?? -1);
      const switched = yield* stateWhere(audio, () => true);
      const unknownOutput = yield* audio.setDefaultOutput(9999).pipe(Effect.flip);
      const unknownInput = yield* audio.setDefaultInput(9999).pipe(Effect.flip);

      expect(switched.speaker?.description).toBe("Test Headphones");
      expect(switched.microphone?.description).toBe("Test Headset Microphone");
      expect(unknownOutput._tag).toBe("AudioCallFailed");
      expect(unknownInput._tag).toBe("AudioCallFailed");
    }),
  ),
);

it.live("reports an app recording the microphone", () =>
  withAudio((audio, remote) =>
    Effect.gen(function* () {
      const recording = yield* Effect.gen(function* () {
        yield* recordMicrophone(remote);
        return yield* stateWhere(audio, (state) => state.privacy.length > 0);
      }).pipe(Effect.scoped);
      const stopped = yield* stateWhere(audio, (state) => state.privacy.length === 0);

      expect(recording.privacy).toEqual([{ kind: "microphone", appName: "pw-record" }]);
      expect(stopped.privacy).toEqual([]);
    }),
  ),
);

it.live("reports audio as unavailable without PipeWire, and its controls do nothing", () =>
  Effect.gen(function* () {
    const audio = yield* Audio;
    const state = yield* audio.changes.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption));
    const stepped = yield* audio.stepVolume("up");
    const muted = yield* audio.toggleMicMute;

    expect({ available: state.available, stepped, muted }).toEqual({
      available: false,
      stepped: null,
      muted: null,
    });
  }).pipe(Effect.provide(Audio.layerAt("/nonexistent/pipewire-0"))),
);

it.live("reconnects and restores controls after PipeWire restarts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runtimeDir = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix: "hydatos-pipewire-restart-",
    });
    const remote = path.join(runtimeDir, "pipewire-0");

    const firstScope = yield* Scope.fork(yield* Scope.Scope);
    yield* privatePipewireIn(runtimeDir).pipe(Scope.provide(firstScope));

    yield* Effect.gen(function* () {
      const audio = yield* Audio;
      const next = yield* watchStates(audio.changes);

      const initial = yield* next((state) => state.speaker?.name === "test-speaker");
      expect(initial.available).toBe(true);

      // Stopping PipeWire drops the connection to unavailable.
      yield* Scope.close(firstScope, Exit.void);
      const dropped = yield* next((state) => !state.available);
      expect(dropped.available).toBe(false);

      // Starting PipeWire again on the same socket brings Audio and its controls back.
      yield* privatePipewireIn(runtimeDir);
      const reconnected = yield* next((state) => state.speaker?.name === "test-speaker");
      expect(reconnected.available).toBe(true);

      const stepped = yield* audio.stepVolume("down");
      expect(stepped?.volume).toBe(0.95);
    }).pipe(Effect.provide(Audio.layerAt(remote)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
