import { Effect, Option, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Audio } from "../services/audio/audio.ts";
import type {
  AudioCallFailed,
  AudioDevice,
  AudioState,
  VolumeDirection,
} from "../services/audio/audio.ts";
import type { PrivacyKind, PrivacyUse } from "../services/audio/privacy.ts";
import { Settings } from "../services/settings/settings.ts";
import { showOsd } from "./osd.ts";
import type { OsdState } from "./osd.ts";
import { shellRuntime } from "./runtime.ts";
import { shellSettings } from "./settings.ts";

export type { AudioDevice, AudioState, PrivacyKind, PrivacyUse };

/** Speakers, microphones, outputs, inputs and apps capturing, updated as they change. */
export const audioState = shellRuntime.atom(Stream.unwrap(Audio.useSync((audio) => audio.changes)));

/** The loudest the speaker goes from the volume keys and slider, from the settings: 1 is 100%. */
export const maxSpeakerVolume = Atom.make((get) =>
  AsyncResult.getOrElse(
    AsyncResult.map(get(shellSettings), (settings) => settings.audio.maxVolume / 100),
    () => 1,
  ),
);

/**
 * The OSD for the speaker: GNOME's volume icons, with an empty bar while muted. Scales the bar
 * across `0..maxVolume` (1 by default) and tints it as a warning above 100%.
 */
export function speakerOsd(speaker: AudioDevice, maxVolume = 1): OsdState {
  if (speaker.muted || speaker.volume <= 0) {
    return { kind: "volume", iconName: "audio-volume-muted-symbolic", level: 0 };
  }

  const osd: OsdState = {
    kind: "volume",
    iconName: `audio-volume-${speakerIconLevel(speaker.volume)}-symbolic`,
    level: speaker.volume / maxVolume,
  };
  return speaker.volume > 1 ? { ...osd, warning: true } : osd;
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

/** Sends a failed audio control to the journal, as the controls show nothing of their own. */
const logFailure = { log: "Error", message: "Changing audio failed" } as const;

/** Runs an audio control and shows the device it changed in the OSD. Failures go to the journal. */
function showChange(
  control: Effect.Effect<AudioDevice | null, AudioCallFailed>,
  osd: (device: AudioDevice) => OsdState,
  get: Atom.FnContext,
) {
  return control.pipe(
    Effect.tap((device) =>
      Effect.sync(() => {
        if (device !== null) {
          get.set(showOsd, osd(device));
        }
      }),
    ),
    Effect.ignore(logFailure),
  );
}

/**
 * Moves the speaker volume one step up or down, never past the maximum volume, both from the
 * settings, and shows it in the OSD. Does nothing without a speaker. Runs concurrently so rapid
 * key repeats queue on `Audio`'s own serializer instead of cancelling each other.
 */
export const stepVolume = shellRuntime.fn(
  Effect.fn("stepVolume")(function* (direction: VolumeDirection, get: Atom.FnContext) {
    const audio = yield* Audio;
    const settings = yield* get.result(shellSettings);
    const maxVolume = settings.audio.maxVolume / 100;
    const step = audio.stepVolume(direction, {
      step: settings.audio.volumeStep / 100,
      maxVolume,
    });
    yield* showChange(step, (device) => speakerOsd(device, maxVolume), get);
  }),
  { concurrent: true },
);

/** Mutes or unmutes the speaker and shows it in the OSD. */
export const toggleSpeakerMute = shellRuntime.fn(
  Effect.fn("toggleSpeakerMute")(function* (_: void, get: Atom.FnContext) {
    const audio = yield* Audio;
    const maxVolume = get(maxSpeakerVolume);
    yield* showChange(audio.toggleMute, (device) => speakerOsd(device, maxVolume), get);
  }),
  { concurrent: true },
);

/** Mutes or unmutes the microphone and shows it in the OSD. */
export const toggleMicMute = shellRuntime.fn(
  Effect.fn("toggleMicMute")(function* (_: void, get: Atom.FnContext) {
    const audio = yield* Audio;
    yield* showChange(audio.toggleMicMute, microphoneOsd, get);
  }),
  { concurrent: true },
);

/**
 * Sets the speaker volume from 0 to the maximum volume in the settings, without an OSD since the
 * slider shows it. A new value replaces one that hasn't started yet, so a quick drag skips the
 * values in between.
 */
export const setSpeakerVolume = shellRuntime.fn(
  Effect.fn("setSpeakerVolume")(function* (volume: number, get: Atom.FnContext) {
    const audio = yield* Audio;
    const settings = yield* get.result(shellSettings);
    yield* audio.setVolume(volume, settings.audio.maxVolume / 100).pipe(Effect.ignore(logFailure));
  }),
);

/**
 * Turns the speaker down to each new maximum volume from `maxVolumes` (1 is 100%) that's lower
 * than the one before and than the speaker's volume, without an OSD. The first maximum and
 * raised ones change nothing, so neither does a louder volume another app set. Failures go to
 * the journal. Runs until interrupted.
 */
export const runVolumeCap = Effect.fn("runVolumeCap")(function* (
  maxVolumes: Stream.Stream<number>,
) {
  const audio = yield* Audio;

  yield* maxVolumes.pipe(
    Stream.changes,
    Stream.zipWithPrevious,
    Stream.runForEach(([previous, maxVolume]) => {
      if (Option.isNone(previous) || maxVolume >= previous.value) {
        return Effect.void;
      }

      return audio.capVolume(maxVolume).pipe(Effect.ignore(logFailure));
    }),
  );
});

/** Caps the speaker volume as the settings lower `audio.maxVolume`. The shell mounts it at startup. */
export const volumeCapWatcher = shellRuntime.atom(
  Effect.gen(function* () {
    const settings = yield* Settings;

    yield* runVolumeCap(settings.changes.pipe(Stream.map((file) => file.audio.maxVolume / 100)));
  }),
);

/** Makes the output with PipeWire id `id` the default speaker. */
export const setDefaultOutput = shellRuntime.fn(
  Effect.fn("setDefaultOutput")(function* (id: number) {
    const audio = yield* Audio;
    yield* audio.setDefaultOutput(id).pipe(Effect.ignore(logFailure));
  }),
);

/**
 * Sets the microphone volume from 0 to 100%, without an OSD since the slider shows it. A new
 * value replaces one that hasn't started yet, so a quick drag skips the values in between.
 */
export const setMicVolume = shellRuntime.fn(
  Effect.fn("setMicVolume")(function* (volume: number) {
    const audio = yield* Audio;
    yield* audio.setMicVolume(volume).pipe(Effect.ignore(logFailure));
  }),
);

/** Makes the input with PipeWire id `id` the default microphone. */
export const setDefaultInput = shellRuntime.fn(
  Effect.fn("setDefaultInput")(function* (id: number) {
    const audio = yield* Audio;
    yield* audio.setDefaultInput(id).pipe(Effect.ignore(logFailure));
  }),
);
