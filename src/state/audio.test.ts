import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Queue, Stream } from "effect";
import { test } from "vitest";
import { privatePipewire } from "../../tests/fixtures/pipewire.ts";
import { Audio } from "../services/audio/audio.ts";
import type { AudioDevice } from "../services/audio/audio.ts";
import { microphoneOsd, runVolumeCap, speakerOsd } from "./audio.ts";

function device(volume: number, muted = false): AudioDevice {
  return { id: 1, name: "test", description: "Test", volume, muted };
}

test("shows GNOME's speaker icon for the volume, and an empty bar while muted", () => {
  expect(
    [
      device(0.8, true),
      device(0),
      device(0.2),
      device(1 / 3),
      device(0.5),
      device(1),
      device(1.2),
    ].map((item) => speakerOsd(item)),
  ).toEqual([
    { kind: "volume", iconName: "audio-volume-muted-symbolic", level: 0 },
    { kind: "volume", iconName: "audio-volume-muted-symbolic", level: 0 },
    { kind: "volume", iconName: "audio-volume-low-symbolic", level: 0.2 },
    { kind: "volume", iconName: "audio-volume-low-symbolic", level: 1 / 3 },
    { kind: "volume", iconName: "audio-volume-medium-symbolic", level: 0.5 },
    { kind: "volume", iconName: "audio-volume-high-symbolic", level: 1 },
    { kind: "volume", iconName: "audio-volume-overamplified-symbolic", level: 1.2, warning: true },
  ]);

  expect(speakerOsd(device(1.2), 1.5)).toEqual({
    kind: "volume",
    iconName: "audio-volume-overamplified-symbolic",
    level: expect.closeTo(0.8),
    warning: true,
  });
});

test("shows whether the microphone is muted, with no bar", () => {
  expect([device(1, true), device(1)].map(microphoneOsd)).toEqual([
    { iconName: "microphone-sensitivity-muted-symbolic" },
    { iconName: "microphone-sensitivity-high-symbolic" },
  ]);
});

it.live("turns the speaker down when the maximum volume drops below it, and leaves it muted", () =>
  Effect.gen(function* () {
    const remote = yield* privatePipewire;

    yield* Effect.gen(function* () {
      const audio = yield* Audio;
      const speakerWhere = (predicate: (speaker: AudioDevice) => boolean) =>
        audio.changes.pipe(
          Stream.filter((state) => state.speaker !== null && predicate(state.speaker)),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
          Effect.timeout("5 seconds"),
        );

      yield* speakerWhere((speaker) => speaker.name === "test-speaker");
      // Louder than the first maximum, as another app could set it.
      yield* audio.setVolume(1.4, 1.5);
      yield* audio.toggleMute;

      const maxVolumes = yield* Queue.unbounded<number>();
      yield* Effect.forkScoped(runVolumeCap(Stream.fromQueue(maxVolumes)));
      // The first maximum and a raised one leave 1.4 alone, so only the drop to 1.2 caps it.
      yield* Queue.offerAll(maxVolumes, [1, 1.5, 1.2]);
      const capped = yield* speakerWhere((speaker) => speaker.volume !== 1.4);

      expect(capped.speaker).toMatchObject({ volume: 1.2, muted: true });
    }).pipe(Effect.provide(Audio.layerAt(remote)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
