import { Cause, Effect } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import {
  Audio,
  type AudioCallFailed,
  type AudioDevice,
  type VolumeDirection,
} from "../services/audio.ts";
import { type OsdState, showOsd } from "./osd.ts";
import { shellRuntime } from "./runtime.ts";

/** The OSD for the speaker: GNOME's volume icons, with an empty bar while muted. */
export function speakerOsd(speaker: AudioDevice): OsdState {
  if (speaker.muted || speaker.volume <= 0) {
    return { iconName: "audio-volume-muted-symbolic", level: 0 };
  }

  return {
    iconName: `audio-volume-${speakerIconLevel(speaker.volume)}-symbolic`,
    level: speaker.volume,
  };
}

/** The OSD for the microphone, which shows only whether it's muted. */
export function microphoneOsd(microphone: AudioDevice): OsdState {
  if (microphone.muted) {
    return { iconName: "microphone-sensitivity-muted-symbolic" };
  }

  return { iconName: "microphone-sensitivity-high-symbolic" };
}

// GNOME's thresholds: thirds of 100%, then overamplified above it.
function speakerIconLevel(volume: number): "low" | "medium" | "high" | "overamplified" {
  if (volume > 1) {
    return "overamplified";
  }

  if (volume > 2 / 3) {
    return "high";
  }

  if (volume > 1 / 3) {
    return "medium";
  }

  return "low";
}

/** Runs an audio control and shows the device it changed in the OSD. Failures go to the journal. */
const showChange = Effect.fnUntraced(function* (
  control: Effect.Effect<AudioDevice | null, AudioCallFailed>,
  osd: (device: AudioDevice) => OsdState,
  get: Atom.FnContext,
) {
  const device = yield* control.pipe(
    Effect.catchTag("AudioCallFailed", (error) =>
      Effect.logError("Changing audio failed", Cause.fail(error)).pipe(Effect.as(null)),
    ),
  );

  if (device === null) {
    return;
  }

  get.set(showOsd, osd(device));
});

/**
 * Moves the speaker volume 5% up or down, up to 100%, and shows it in the OSD. Does nothing
 * without a speaker.
 */
export const stepVolume = shellRuntime.fn(
  Effect.fn("stepVolume")(function* (direction: VolumeDirection, get: Atom.FnContext) {
    const audio = yield* Audio;
    yield* showChange(audio.stepVolume(direction), speakerOsd, get);
  }),
);

/** Mutes or unmutes the speaker and shows it in the OSD. */
export const toggleSpeakerMute = shellRuntime.fn(
  Effect.fn("toggleSpeakerMute")(function* (_: void, get: Atom.FnContext) {
    const audio = yield* Audio;
    yield* showChange(audio.toggleMute, speakerOsd, get);
  }),
);

/** Mutes or unmutes the microphone and shows it in the OSD. */
export const toggleMicMute = shellRuntime.fn(
  Effect.fn("toggleMicMute")(function* (_: void, get: Atom.FnContext) {
    const audio = yield* Audio;
    yield* showChange(audio.toggleMicMute, microphoneOsd, get);
  }),
);
