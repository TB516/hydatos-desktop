import { expect, test } from "vitest";
import type { AudioDevice } from "../services/audio/audio.ts";
import { microphoneOsd, speakerOsd } from "./audio.ts";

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
