import { TYPE_BOOLEAN } from "@gtkx/runtime";
import { Cause, Context, Duration, Effect, Exit, Layer, Scope, Semaphore, Stream } from "effect";
import {
  AudioCallFailed,
  connect,
  defaultNodeId,
  emitPluginAction,
  MICROPHONE_CLASS,
  readState,
  requestPluginChange,
  roundVolume,
  SPEAKER_CLASS,
  setMixerVolume,
  unavailableState,
  watchState,
} from "./wireplumber.ts";
import type { AudioDevice, AudioState } from "./wireplumber.ts";

export type { AudioDevice, AudioState };
export { AudioCallFailed };

const DEFAULT_VOLUME_STEP = 0.05;
const DEFAULT_MAX_VOLUME = 1;
const RECONNECT_INITIAL_MS = 500;
const RECONNECT_MAX_MS = 10_000;

/** Which way a volume key moves the volume. */
export type VolumeDirection = "up" | "down";

/** How far one volume step goes, and how loud it may get. */
export type VolumeStepOptions = {
  /** The change per step. Defaults to 5% (0.05). */
  readonly step?: number;
  /** The loudest a step goes. Defaults to 100% (1); above 1 overamplifies. */
  readonly maxVolume?: number;
};

/**
 * Speaker and microphone volume, the default output, and which apps capture the microphone,
 * camera or screen, from PipeWire through WirePlumber. Without PipeWire the state reports
 * `available: false` and the controls do nothing, so the service never fails to start.
 */
export class Audio extends Context.Service<
  Audio,
  {
    /** The current audio state, then the new state after every change. */
    readonly changes: Stream.Stream<AudioState>;
    /**
     * Sets the speaker's volume, kept between 0 and `maxVolume` (default 1). Any volume above 0
     * unmutes. Returns the speaker as changed, or null without one.
     */
    readonly setVolume: (
      volume: number,
      maxVolume?: number,
    ) => Effect.Effect<AudioDevice | null, AudioCallFailed>;
    /**
     * Turns the speaker's volume down to `maxVolume` when it's above it, leaving it muted or
     * unmuted. Returns the speaker as changed, or null without one.
     */
    readonly capVolume: (maxVolume: number) => Effect.Effect<AudioDevice | null, AudioCallFailed>;
    /**
     * Moves the speaker's volume one step up or down, never past `maxVolume`. Returns the
     * speaker as changed, or null without one.
     */
    readonly stepVolume: (
      direction: VolumeDirection,
      options?: VolumeStepOptions,
    ) => Effect.Effect<AudioDevice | null, AudioCallFailed>;
    /** Mutes or unmutes the speaker. Returns it as changed, or null without one. */
    readonly toggleMute: Effect.Effect<AudioDevice | null, AudioCallFailed>;
    /** Mutes or unmutes the microphone. Returns it as changed, or null without one. */
    readonly toggleMicMute: Effect.Effect<AudioDevice | null, AudioCallFailed>;
    /**
     * Sets the microphone's volume, kept between 0 and 1. Any volume above 0 unmutes. Returns
     * the microphone as changed, or null without one.
     */
    readonly setMicVolume: (volume: number) => Effect.Effect<AudioDevice | null, AudioCallFailed>;
    /** Makes the output with PipeWire id `id` the default. */
    readonly setDefaultOutput: (id: number) => Effect.Effect<void, AudioCallFailed>;
    /** Makes the input with PipeWire id `id` the default. */
    readonly setDefaultInput: (id: number) => Effect.Effect<void, AudioCallFailed>;
  }
>()("hydatos-shell/Audio") {
  /**
   * Connects to the PipeWire socket at `remote`, which tests point at a private PipeWire, or
   * the session's own when null.
   */
  static layerAt(remote: string | null) {
    return Layer.effect(
      Audio,
      Effect.gen(function* () {
        const scope = yield* Effect.scope;
        const connecting = yield* Semaphore.make(1);
        let active: {
          readonly connection: Effect.Success<ReturnType<typeof connect>>;
          readonly scope: Scope.Closeable;
        } | null = null;
        // Logs unavailability once at warning until PipeWire connects again, so a machine without
        // PipeWire doesn't flood the journal on every reconnect backoff.
        let loggedUnavailable = false;

        // Connects on first use, and reconnects whenever PipeWire drops or restarts. Each attempt
        // gets its own scope, so a failed or dropped connection closes what it opened.
        const getConnection = Effect.gen(function* () {
          if (active !== null && active.connection.core.isConnected()) {
            return active.connection;
          }

          if (active !== null) {
            const stale = active;
            active = null;
            yield* Scope.close(stale.scope, Exit.void);
          }

          const attempt = yield* Scope.fork(scope);

          return yield* connect(remote).pipe(
            Effect.timeout("5 seconds"),
            Scope.provide(attempt),
            Effect.tap((connection) =>
              Effect.sync(() => {
                active = { connection, scope: attempt };
                loggedUnavailable = false;
              }),
            ),
            Effect.onError((cause) => Scope.close(attempt, Exit.failCause(cause))),
            Effect.catch((error) => {
              const log = loggedUnavailable
                ? Effect.logDebug("PipeWire is still unavailable", Cause.fail(error))
                : Effect.logWarning("PipeWire is unavailable", Cause.fail(error));
              loggedUnavailable = true;
              return log.pipe(Effect.as(null));
            }),
          );
        }).pipe(Semaphore.withPermit(connecting));

        /** Watches PipeWire across restarts, backing off while it's away and resetting once back. */
        const followConnections = (delayMs: number): Stream.Stream<AudioState> =>
          Stream.unwrap(
            Effect.map(getConnection, (connection) => {
              if (connection === null) {
                const nextDelayMs = Math.min(RECONNECT_MAX_MS, delayMs * 2);
                return Stream.succeed(unavailableState).pipe(
                  Stream.concat(
                    Stream.fromEffectDrain(Effect.sleep(Duration.millis(delayMs))).pipe(
                      Stream.concat(Stream.suspend(() => followConnections(nextDelayMs))),
                    ),
                  ),
                );
              }

              return watchState(connection).pipe(
                Stream.concat(Stream.succeed(unavailableState)),
                Stream.concat(
                  Stream.fromEffectDrain(Effect.sleep(Duration.millis(RECONNECT_INITIAL_MS))).pipe(
                    Stream.concat(Stream.suspend(() => followConnections(RECONNECT_INITIAL_MS))),
                  ),
                ),
              );
            }),
          );

        /** The current state with the connection behind it, or null while PipeWire is away. */
        const current = Effect.map(getConnection, (connection) => {
          if (connection === null || !connection.core.isConnected()) {
            return null;
          }

          return { connection, state: readState(connection) };
        });

        // WirePlumber reports a volume only once PipeWire has applied it, so changes run one at
        // a time and each waits for that, or a quick second key press would step from the old
        // volume. Interrupting a change, like an action that starts again, still lets it finish.
        const controls = yield* Semaphore.make(1);

        /** Changes the volume or mute of the `pick`ed device, or returns null without one. */
        const changeDevice = (
          pick: (state: AudioState) => AudioDevice | null,
          change: (device: AudioDevice) => { readonly volume?: number; readonly muted: boolean },
        ) =>
          Effect.gen(function* () {
            const now = yield* current;
            const device = now === null ? null : pick(now.state);

            if (now === null || device === null) {
              return null;
            }

            const changed = { ...device, ...change(device) };

            if (changed.volume !== device.volume || changed.muted !== device.muted) {
              yield* setMixerVolume(now.connection.mixer, device.id, changed);
            }

            return changed;
          }).pipe(Effect.uninterruptible, Semaphore.withPermit(controls));

        // Any volume above silent unmutes, like GNOME's volume keys and sliders.
        const deviceVolume = (device: AudioDevice, volume: number) => ({
          volume,
          muted: volume > 0 ? false : device.muted,
        });

        /** Makes the device with PipeWire id `id` the default for `mediaClass`. */
        const setDefaultDevice = Effect.fn("Audio.setDefaultDevice")(
          function* (mediaClass: typeof SPEAKER_CLASS | typeof MICROPHONE_CLASS, id: number) {
            const now = yield* current;

            if (now === null) {
              return;
            }

            const isOutput = mediaClass === SPEAKER_CLASS;
            const currentDefault = isOutput ? now.state.speaker : now.state.microphone;

            // WirePlumber sends no change for a device that's already the default.
            if (currentDefault?.id === id) {
              return;
            }

            const kind = isOutput ? "output" : "input";
            const device = (isOutput ? now.state.outputs : now.state.inputs).find(
              (candidate) => candidate.id === id,
            );

            if (device === undefined) {
              return yield* new AudioCallFailed({ message: `No audio ${kind} has id ${id}` });
            }

            const { defaultNodes } = now.connection;

            yield* requestPluginChange(
              defaultNodes,
              Effect.gen(function* () {
                const changed = emitPluginAction(
                  defaultNodes,
                  "set-default-configured-node-name",
                  [mediaClass, device.name],
                  TYPE_BOOLEAN,
                ).getBoolean();

                if (!changed) {
                  return yield* new AudioCallFailed({
                    message: `WirePlumber didn't make ${device.name} the default ${kind}`,
                  });
                }
              }),
              () => defaultNodeId(defaultNodes, mediaClass) === id,
            );
          },
          Effect.uninterruptible,
          Semaphore.withPermit(controls),
        );

        return Audio.of({
          changes: followConnections(RECONNECT_INITIAL_MS).pipe(Stream.changes),

          setVolume: (volume, maxVolume = DEFAULT_MAX_VOLUME) => {
            if (!Number.isFinite(volume)) {
              return Effect.fail(new AudioCallFailed({ message: `${volume} isn't a volume` }));
            }

            return changeDevice(
              (state) => state.speaker,
              (speaker) => deviceVolume(speaker, clampVolume(volume, maxVolume)),
            ).pipe(Effect.withSpan("Audio.setVolume"));
          },

          capVolume: (maxVolume) =>
            changeDevice(
              (state) => state.speaker,
              (speaker) => ({
                volume: Math.min(speaker.volume, roundVolume(maxVolume)),
                muted: speaker.muted,
              }),
            ).pipe(Effect.withSpan("Audio.capVolume")),

          stepVolume: (direction, options) =>
            changeDevice(
              (state) => state.speaker,
              (speaker) =>
                deviceVolume(
                  speaker,
                  steppedVolume(
                    speaker.volume,
                    direction,
                    options?.step ?? DEFAULT_VOLUME_STEP,
                    options?.maxVolume ?? DEFAULT_MAX_VOLUME,
                  ),
                ),
            ).pipe(Effect.withSpan("Audio.stepVolume")),

          toggleMute: changeDevice(
            (state) => state.speaker,
            (speaker) => ({ muted: !speaker.muted }),
          ).pipe(Effect.withSpan("Audio.toggleMute")),

          toggleMicMute: changeDevice(
            (state) => state.microphone,
            (microphone) => ({ muted: !microphone.muted }),
          ).pipe(Effect.withSpan("Audio.toggleMicMute")),

          setMicVolume: (volume) => {
            if (!Number.isFinite(volume)) {
              return Effect.fail(new AudioCallFailed({ message: `${volume} isn't a volume` }));
            }

            return changeDevice(
              (state) => state.microphone,
              (microphone) => deviceVolume(microphone, clampVolume(volume, DEFAULT_MAX_VOLUME)),
            ).pipe(Effect.withSpan("Audio.setMicVolume"));
          },

          setDefaultOutput: (id) => setDefaultDevice(SPEAKER_CLASS, id),

          setDefaultInput: (id) => setDefaultDevice(MICROPHONE_CLASS, id),
        });
      }),
    );
  }

  static readonly layer = Audio.layerAt(null);
}

/**
 * Moves `volume` one step, never past `maxVolume` going up. A volume that's already above
 * `maxVolume`, set by another app, stays put on the way up rather than dropping.
 */
function steppedVolume(
  volume: number,
  direction: VolumeDirection,
  step: number,
  maxVolume: number,
): number {
  if (direction === "up") {
    return roundVolume(Math.min(Math.max(volume, maxVolume), volume + step));
  }

  return roundVolume(Math.max(0, volume - step));
}

function clampVolume(volume: number, maxVolume: number): number {
  return roundVolume(Math.min(maxVolume, Math.max(0, volume)));
}
