import { NodeServices } from "@effect/platform-node";
import { Effect, type Scope, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { expect, test } from "vitest";
import { privatePipewire, recordMicrophone } from "../../tests/fixtures/pipewire.ts";
import { Audio, type AudioState } from "./audio.ts";

/**
 * Runs `use` against an Audio service connected to its own private PipeWire, once WirePlumber
 * has picked the test speaker and microphone as the defaults. `signal` is the test's, so a test
 * that times out still stops PipeWire and WirePlumber.
 */
async function withAudio<A>(
  signal: AbortSignal,
  use: (
    audio: Audio["Service"],
    remote: string,
  ) => Effect.Effect<A, unknown, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>,
) {
  const program = Effect.gen(function* () {
    const remote = yield* privatePipewire;

    return yield* Effect.gen(function* () {
      const audio = yield* Audio;
      yield* stateWhere(
        audio,
        (state) => state.speaker?.name === "test-speaker" && state.microphone !== null,
      );
      return yield* use(audio, remote);
    }).pipe(Effect.provide(Audio.layerAt(remote)));
  });

  return Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)), {
    signal,
  });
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

test("reports the default speaker, every output and the default microphone", async ({ signal }) => {
  const state = await withAudio(signal, (audio) => stateWhere(audio, () => true));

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
    privacy: [],
  });
});

test("steps the volume by 5% between silent and 100%, or by a custom step and limit", async ({
  signal,
}) => {
  const volumes = await withAudio(signal, (audio) =>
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

      return { atFull, lowered, overamplified, aboveDefaultLimit, loweredFromAbove, silent };
    }),
  );

  expect(volumes).toEqual({
    atFull: 1,
    lowered: 0.95,
    overamplified: [1.05, 1.15, 1.25, 1.35, 1.45, 1.5],
    // A volume above the limit, like one another app set, never drops on the way up.
    aboveDefaultLimit: 1.5,
    loweredFromAbove: 1.45,
    silent: 0,
  });
});

test("mutes the speaker and microphone, and changing the volume unmutes the speaker", async ({
  signal,
}) => {
  const result = await withAudio(signal, (audio) =>
    Effect.gen(function* () {
      const speakerMuted = yield* audio.toggleMute;
      const steppedDown = yield* audio.stepVolume("down");
      const micMuted = yield* audio.toggleMicMute;
      const state = yield* stateWhere(audio, (state) => state.microphone?.muted === true);

      return {
        speakerMuted: speakerMuted?.muted,
        steppedDown: { volume: state.speaker?.volume, muted: steppedDown?.muted },
        speakerAfterMicMute: state.speaker?.muted,
        micMuted: micMuted?.muted,
      };
    }),
  );

  expect(result).toEqual({
    speakerMuted: true,
    steppedDown: { volume: 0.95, muted: false },
    speakerAfterMicMute: false,
    micMuted: true,
  });
});

test("makes another output the default", async ({ signal }) => {
  const result = await withAudio(signal, (audio) =>
    Effect.gen(function* () {
      const { outputs } = yield* stateWhere(audio, () => true);
      const headphones = outputs.find((output) => output.name === "test-headphones");

      yield* audio.setDefaultOutput(headphones?.id ?? -1);
      const switched = yield* stateWhere(audio, () => true);
      const unknown = yield* audio.setDefaultOutput(9_999).pipe(Effect.flip);

      return { speaker: switched.speaker?.description, unknown: unknown._tag };
    }),
  );

  expect(result).toEqual({ speaker: "Test Headphones", unknown: "AudioCallFailed" });
});

test("reports an app recording the microphone", async ({ signal }) => {
  const privacy = await withAudio(signal, (audio, remote) =>
    Effect.gen(function* () {
      const recording = yield* Effect.gen(function* () {
        yield* recordMicrophone(remote);
        return yield* stateWhere(audio, (state) => state.privacy.length > 0);
      }).pipe(Effect.scoped);
      const stopped = yield* stateWhere(audio, (state) => state.privacy.length === 0);

      return { recording: recording.privacy, stopped: stopped.privacy };
    }),
  );

  expect(privacy).toEqual({
    recording: [{ kind: "microphone", appName: "pw-record" }],
    stopped: [],
  });
});

test("reports audio as unavailable without PipeWire, and its controls do nothing", async () => {
  const program = Effect.gen(function* () {
    const audio = yield* Audio;
    const state = yield* audio.changes.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption));
    const stepped = yield* audio.stepVolume("up");
    const muted = yield* audio.toggleMicMute;

    return { available: state.available, stepped, muted };
  }).pipe(Effect.provide(Audio.layerAt("/nonexistent/pipewire-0")));

  expect(await Effect.runPromise(program)).toEqual({
    available: false,
    stepped: null,
    muted: null,
  });
});
