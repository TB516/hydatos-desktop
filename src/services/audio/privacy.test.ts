import { expect, test } from "vitest";
import { privacyUses } from "./privacy.ts";
import type { PipewireLink, PipewireNode } from "./privacy.ts";

// Built by hand because neither test tier can run a camera or a compositor's screencast. The
// microphone path is also covered for real, against a private PipeWire, in audio.test.ts.

function node(
  id: number,
  state: "running" | "idle",
  properties: Readonly<Record<string, string>>,
): PipewireNode {
  return { id, running: state === "running", properties: new Map(Object.entries(properties)) };
}

function link(outputNodeId: number, inputNodeId: number): PipewireLink {
  return { outputNodeId, inputNodeId };
}

const microphone = node(1, "running", { "media.class": "Audio/Source", "device.api": "alsa" });
const speaker = node(2, "running", { "media.class": "Audio/Sink", "device.api": "alsa" });
const camera = node(3, "running", { "media.class": "Video/Source", "device.api": "v4l2" });
const screencast = node(4, "running", { "media.class": "Video/Source", "node.name": "niri" });
// An interface with both inputs and outputs, which counts as a microphone.
const duplex = node(5, "running", { "media.class": "Audio/Duplex", "device.api": "alsa" });

function capture(id: number, state: "running" | "idle", properties: Record<string, string>) {
  return node(id, state, { "media.class": "Stream/Input/Audio", ...properties });
}

test("reports each app capturing the microphone, camera or screen once per kind", () => {
  const discordVoice = capture(10, "running", { "application.name": "Discord" });
  const discordSecondStream = capture(11, "running", { "application.name": "Discord" });
  const browserCamera = node(12, "running", {
    "media.class": "Stream/Input/Video",
    "application.name": "Firefox",
  });
  const obs = node(13, "running", {
    "media.class": "Stream/Input/Video",
    "application.name": "OBS",
  });

  const uses = privacyUses(
    [microphone, camera, screencast, discordVoice, discordSecondStream, browserCamera, obs],
    [link(1, 10), link(1, 11), link(3, 12), link(4, 13), link(4, 12)],
  );

  expect(uses).toEqual([
    { kind: "microphone", appName: "Discord" },
    { kind: "camera", appName: "Firefox" },
    { kind: "screen-share", appName: "Firefox" },
    { kind: "screen-share", appName: "OBS" },
  ]);
});

test("ignores idle streams, level meters and recordings of a speaker", () => {
  const idleCall = capture(10, "idle", { "application.name": "Discord" });
  const levelMeter = capture(11, "running", {
    "application.name": "pavucontrol",
    "stream.monitor": "true",
  });
  const visualizer = capture(12, "running", {
    "application.name": "cava",
    "stream.capture.sink": "true",
  });
  const speakerRecorder = capture(13, "running", { "application.name": "OBS" });
  const unlinked = capture(14, "running", { "application.name": "Recorder" });

  const uses = privacyUses(
    [microphone, speaker, duplex, idleCall, levelMeter, visualizer, speakerRecorder, unlinked],
    [link(1, 10), link(1, 11), link(5, 12), link(2, 13)],
  );

  expect(uses).toEqual([]);
});

test("names an app by its binary or node when it gives no application name", () => {
  const binaryOnly = capture(10, "running", { "application.process.binary": "arecord" });
  const nodeOnly = capture(11, "running", { "node.name": "alsa_capture.voice" });

  const uses = privacyUses([microphone, binaryOnly, nodeOnly], [link(1, 10), link(1, 11)]);

  expect(uses).toEqual([
    { kind: "microphone", appName: "alsa_capture.voice" },
    { kind: "microphone", appName: "arecord" },
  ]);
});
