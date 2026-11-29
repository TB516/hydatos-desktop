import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as Wp from "@gtkx/gi/wp";
import {
  getInstanceType,
  TYPE_BOOLEAN,
  TYPE_UINT,
  TYPE_VARIANT,
  typeFromName,
} from "@gtkx/runtime";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import {
  type PipewireLink,
  type PipewireNode,
  type PrivacyUse,
  privacyUses,
} from "./audio-privacy.ts";
import { connectScoped } from "./gobject.ts";

const SPEAKER_CLASS = "Audio/Sink";
const MICROPHONE_CLASS = "Audio/Source";
// Filters such as noise suppression offer their own microphone, which can be the default too.
const INPUT_CLASSES = new Set([MICROPHONE_CLASS, "Audio/Source/Virtual"]);
const DEFAULT_VOLUME_STEP = 0.05;
const DEFAULT_MAX_VOLUME = 1;

/** One audio device, such as a speaker or microphone. */
export type AudioDevice = {
  /** PipeWire's bound id for the device's node. */
  readonly id: number;
  /** PipeWire's `node.name`, which stays the same across restarts. */
  readonly name: string;
  /** The name to show people. */
  readonly description: string;
  /** Volume on the perceptual (cubic) scale that GNOME and pavucontrol show, where 1 is 100%. */
  readonly volume: number;
  readonly muted: boolean;
};

/** Everything the shell shows about audio, from PipeWire through WirePlumber. */
export type AudioState = {
  /** False when PipeWire can't be reached, so audio controls hide. */
  readonly available: boolean;
  /** The default output, or null when there's none. */
  readonly speaker: AudioDevice | null;
  /** Every output, sorted by description, for picking the default. */
  readonly outputs: ReadonlyArray<AudioDevice>;
  /** The default input, or null when there's none. */
  readonly microphone: AudioDevice | null;
  /** Every input, sorted by description, for picking the default. */
  readonly inputs: ReadonlyArray<AudioDevice>;
  /** Apps capturing the microphone, camera or screen right now. */
  readonly privacy: ReadonlyArray<PrivacyUse>;
};

/** Which way a volume key moves the volume. */
export type VolumeDirection = "up" | "down";

/** How far one volume step goes, and how loud it may get. */
export type VolumeStepOptions = {
  /** The change per step. Defaults to 5% (0.05). */
  readonly step?: number;
  /** The loudest a step goes. Defaults to 100% (1); above 1 overamplifies. */
  readonly maxVolume?: number;
};

/** WirePlumber refused a volume, mute or default device change. */
export class AudioCallFailed extends Schema.TaggedError<
  AudioCallFailed,
  { readonly brand: unique symbol }
>()("AudioCallFailed", {
  message: Schema.String,
}) {}

class PipewireUnavailable extends Schema.TaggedError<
  PipewireUnavailable,
  { readonly brand: unique symbol }
>()("PipewireUnavailable", {
  message: Schema.String,
}) {}

const unavailableState: AudioState = {
  available: false,
  speaker: null,
  outputs: [],
  microphone: null,
  inputs: [],
  privacy: [],
};

type Connection = {
  readonly core: Wp.Core;
  readonly objects: Wp.ObjectManager;
  /** WirePlumber's `mixer-api` plugin, which reads and sets volumes the way `wpctl` does. */
  readonly mixer: Wp.Plugin;
  /** WirePlumber's `default-nodes-api` plugin, which knows and sets the default devices. */
  readonly defaultNodes: Wp.Plugin;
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

        // Connects on first use and only once, like Battery, so waiting for PipeWire never
        // holds up the shared runtime. PipeWire is socket-activated, so it's there at login.
        // The attempt gets its own scope, so one that fails or times out closes what it opened.
        const getConnection = yield* Effect.cached(
          Effect.gen(function* () {
            const attempt = yield* Scope.fork(scope);

            return yield* connect(remote).pipe(
              Effect.timeout("5 seconds"),
              Scope.provide(attempt),
              Effect.onError((cause) => Scope.close(attempt, Exit.failCause(cause))),
            );
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("PipeWire is unavailable", Cause.fail(error)).pipe(Effect.as(null)),
            ),
            // A GTKX binding that throws is a defect, which would otherwise stay cached.
            Effect.catchDefect((defect) =>
              Effect.logWarning("PipeWire is unavailable", Cause.die(defect)).pipe(Effect.as(null)),
            ),
          ),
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
          changes: Stream.unwrap(
            Effect.map(getConnection, (connection) => {
              if (connection === null) {
                return Stream.succeed(unavailableState);
              }

              return watchState(connection).pipe(Stream.changes);
            }),
          ),

          setVolume: (volume, maxVolume = DEFAULT_MAX_VOLUME) => {
            if (!Number.isFinite(volume)) {
              return Effect.fail(new AudioCallFailed({ message: `${volume} isn't a volume` }));
            }

            return changeDevice(
              (state) => state.speaker,
              (speaker) => deviceVolume(speaker, clampVolume(volume, maxVolume)),
            ).pipe(Effect.withSpan("Audio.setVolume"));
          },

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

/** Drops the floating-point noise of the cubic scale, so 0.49999999 reads as 50%. */
function roundVolume(volume: number): number {
  return Math.round(volume * 10_000) / 10_000;
}

// wp_init can't install its log handlers twice, so it's asked only to set up PipeWire and its
// types, which is safe to repeat. The shell keeps GLib's own log handling.
const WP_INIT_FLAGS = Wp.InitFlags.PIPEWIRE | Wp.InitFlags.SPA_TYPES;

/** The cubic value of `mixer-api`'s `scale` property, the scale `wpctl` and pavucontrol use. */
const CUBIC_VOLUME_SCALE = 1;

const connect = Effect.fnUntraced(function* (remote: string | null) {
  Wp.init(WP_INIT_FLAGS);

  const properties = Wp.Properties.newEmpty();

  if (remote !== null) {
    properties.set("remote.name", remote);
  }

  // Effect resumes a waiting fiber right inside the signal that woke it, so closing can start
  // inside a plugin's signal. Yielding first lets the signal finish before the plugin is freed.
  const core = yield* Effect.acquireRelease(
    Effect.sync(() => Wp.Core.new(null, null, properties)),
    (core) => Effect.yieldNow.pipe(Effect.andThen(Effect.sync(() => core.disconnect()))),
  );

  if (!core.connect()) {
    return yield* new PipewireUnavailable({ message: "Couldn't connect to PipeWire" });
  }

  const mixer = yield* loadPlugin(core, "libwireplumber-module-mixer-api", "mixer-api");
  const defaultNodes = yield* loadPlugin(
    core,
    "libwireplumber-module-default-nodes-api",
    "default-nodes-api",
  );

  const scale = new GObject.Value();
  scale.init(typeFromName("WpMixerApiVolumeScale"));
  scale.setEnum(CUBIC_VOLUME_SCALE);
  mixer.setProperty("scale", scale);

  const objects = Wp.ObjectManager.new();
  objects.addInterestFull(Wp.ObjectInterest.newType(Wp.Node));
  objects.addInterestFull(Wp.ObjectInterest.newType(Wp.Link));
  // Properties, node states and link ends all come with the objects' info.
  objects.requestObjectFeatures(Wp.Node, Wp.ProxyFeatures.PIPEWIRE_OBJECT_FEATURES_MINIMAL);
  objects.requestObjectFeatures(Wp.Link, Wp.ProxyFeatures.PIPEWIRE_OBJECT_FEATURES_MINIMAL);

  yield* Effect.gen(function* () {
    const installed = yield* Deferred.make<void>();
    yield* connectScoped(objects, () =>
      objects.connect("installed", () => Deferred.doneUnsafe(installed, Effect.void)),
    );
    core.installObjectManager(objects);
    yield* Deferred.await(installed);
  }).pipe(Effect.scoped);

  return { core, objects, mixer, defaultNodes } satisfies Connection;
});

const loadPlugin = Effect.fnUntraced(function* (core: Wp.Core, module: string, name: string) {
  yield* Effect.tryPromise(() => core.loadComponent(module, "module", null, name));
  const plugin = Wp.Plugin.find(core, name);

  if (plugin === null) {
    return yield* new PipewireUnavailable({ message: `WirePlumber has no ${name} plugin` });
  }

  yield* Effect.tryPromise(() => plugin.activate(Wp.PluginFeatures.ENABLED));
  return plugin;
});

/**
 * Emits the state now and after every change in PipeWire's graph, volumes or defaults. Signals
 * only tick, and a burst of them reads the state once.
 */
function watchState(connection: Connection): Stream.Stream<AudioState> {
  const { core, objects, mixer, defaultNodes } = connection;

  const ticks = Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const refresh = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        // A capture only counts while its stream runs, so every node's state is watched too.
        const nodeHandlers = new Map<Wp.Node, bigint>();
        const watchNode = (object: unknown) => {
          if (object instanceof Wp.Node) {
            nodeHandlers.set(object, object.connect("state-changed", refresh));
          }
        };
        const unwatchNode = (object: unknown) => {
          const handlerId = object instanceof Wp.Node ? nodeHandlers.get(object) : undefined;

          if (object instanceof Wp.Node && handlerId !== undefined) {
            GObject.signalHandlerDisconnect(object, handlerId);
            nodeHandlers.delete(object);
          }
        };

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const node of nodeHandlers.keys()) {
              unwatchNode(node);
            }
          }),
        );

        for (const object of listObjects(objects)) {
          watchNode(object);
        }

        yield* connectScoped(objects, () => objects.connect("object-added", watchNode));
        yield* connectScoped(objects, () => objects.connect("object-removed", unwatchNode));
        yield* connectScoped(objects, () => objects.connect("objects-changed", refresh));
        // The plugins' modules add their `changed` signals at runtime, so GIR doesn't know them,
        // and `Core.connect` is WirePlumber's own method, which hides the signal one.
        yield* connectScoped(mixer, () =>
          GObject.signalConnectClosure(mixer, "changed", refresh, false),
        );
        yield* connectScoped(defaultNodes, () =>
          GObject.signalConnectClosure(defaultNodes, "changed", refresh, false),
        );
        yield* connectScoped(core, () =>
          GObject.signalConnectClosure(core, "disconnected", refresh, false),
        );

        refresh();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

  // Reads the state after the signal that ticked has finished, never inside it, so a binding
  // that throws fails the stream rather than the signal, which would end the shell.
  return ticks.pipe(
    Stream.mapEffect(() =>
      Effect.yieldNow.pipe(
        Effect.andThen(
          Effect.sync(() => (core.isConnected() ? readState(connection) : unavailableState)),
        ),
      ),
    ),
  );
}

function readState(connection: Connection): AudioState {
  const nodes: Array<PipewireNode> = [];
  const links: Array<PipewireLink> = [];

  for (const object of listObjects(connection.objects)) {
    if (object instanceof Wp.Node) {
      nodes.push(pipewireNode(object));
    } else if (object instanceof Wp.Link) {
      const [outputNodeId, , inputNodeId] = object.getLinkedObjectIds();
      links.push({ outputNodeId, inputNodeId });
    }
  }

  const speakerId = defaultNodeId(connection.defaultNodes, SPEAKER_CLASS);
  const microphoneId = defaultNodeId(connection.defaultNodes, MICROPHONE_CLASS);

  const devicesOf = (isClass: (mediaClass: string | undefined) => boolean) =>
    nodes
      .filter((node) => isClass(node.properties.get("media.class")))
      .flatMap((node) => audioDevice(connection.mixer, node) ?? [])
      .toSorted((a, b) => a.description.localeCompare(b.description));

  const outputs = devicesOf((mediaClass) => mediaClass === SPEAKER_CLASS);
  const inputs = devicesOf(
    (mediaClass) => mediaClass !== undefined && INPUT_CLASSES.has(mediaClass),
  );

  return {
    available: true,
    speaker: outputs.find((output) => output.id === speakerId) ?? null,
    outputs,
    microphone: inputs.find((input) => input.id === microphoneId) ?? null,
    inputs,
    privacy: privacyUses(nodes, links),
  };
}

function listObjects(objects: Wp.ObjectManager): Array<unknown> {
  return iteratorItems(objects.newIterator());
}

function iteratorItems(iterator: Wp.Iterator): Array<unknown> {
  const items: Array<unknown> = [];

  for (let [more, item] = iterator.next(); more; [more, item] = iterator.next()) {
    items.push(item);
  }

  return items;
}

function pipewireNode(node: Wp.Node): PipewireNode {
  const properties = new Map<string, string>();
  // A node that's going away can lose its info, and its properties with it, before it's removed.
  const nodeProperties: Wp.Properties | null = node.getProperties();
  const items = nodeProperties === null ? [] : iteratorItems(nodeProperties.newIterator());

  for (const item of items) {
    if (item instanceof Wp.PropertiesItem) {
      properties.set(item.getKey(), item.getValue());
    }
  }

  const [state] = node.getState();
  return { id: node.getBoundId(), running: state === Wp.NodeState.RUNNING, properties };
}

/** The device behind `node`, or null while WirePlumber has no volume for it yet. */
function audioDevice(mixer: Wp.Plugin, node: PipewireNode): AudioDevice | null {
  const { id, properties } = node;
  const volume = emitPluginAction(mixer, "get-volume", [uintValue(id)], TYPE_VARIANT).getVariant();

  if (volume === null) {
    return null;
  }

  const name = properties.get("node.name") ?? `node-${id}`;

  return {
    id,
    name,
    description: properties.get("node.description") ?? properties.get("node.nick") ?? name,
    volume: roundVolume(volume.lookupValue("volume", null)?.getDouble() ?? 0),
    muted: volume.lookupValue("mute", null)?.getBoolean() ?? false,
  };
}

function defaultNodeId(defaultNodes: Wp.Plugin, mediaClass: string): number {
  return emitPluginAction(defaultNodes, "get-default-node", [mediaClass], TYPE_UINT).getUint();
}

/** Sets a node's volume and mute through `mixer-api`, and waits until PipeWire has applied them. */
function setMixerVolume(
  mixer: Wp.Plugin,
  id: number,
  change: { readonly volume: number; readonly muted: boolean },
): Effect.Effect<void, AudioCallFailed> {
  const dict = GLib.VariantDict.new(null);
  dict.insertValue("volume", GLib.Variant.newDouble(change.volume));
  dict.insertValue("mute", GLib.Variant.newBoolean(change.muted));

  const volume = new GObject.Value();
  volume.init(TYPE_VARIANT);
  volume.setVariant(dict.end());

  return requestPluginChange(
    mixer,
    Effect.gen(function* () {
      const accepted = emitPluginAction(
        mixer,
        "set-volume",
        [uintValue(id), volume],
        TYPE_BOOLEAN,
      ).getBoolean();

      if (!accepted) {
        return yield* new AudioCallFailed({ message: `WirePlumber didn't change node ${id}` });
      }
    }),
    (changedId) => changedId === id,
  );
}

/**
 * Runs `request`, a call to one of `plugin`'s actions, then waits for a `changed` signal from the
 * plugin after which `applied` holds. `mixer-api` passes the id of the node that changed, and
 * `default-nodes-api` passes nothing. PipeWire normally takes milliseconds; if it never reports
 * back, the wait ends after a second.
 */
function requestPluginChange<E>(
  plugin: Wp.Plugin,
  request: Effect.Effect<void, E>,
  applied: (changedId: number | undefined) => boolean,
): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const changes = yield* Queue.unbounded<number | undefined>();
    yield* connectScoped(plugin, () =>
      GObject.signalConnectClosure(
        plugin,
        "changed",
        (_plugin: Wp.Plugin, changedId?: number) => {
          Queue.offerUnsafe(changes, changedId);
        },
        false,
      ),
    );

    yield* request;

    yield* Queue.take(changes).pipe(
      // Checks after the plugin finishes its `changed` signal, rather than inside it.
      Effect.tap(() => Effect.yieldNow),
      Effect.repeat({ until: applied }),
      Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.void }),
    );
  }).pipe(Effect.scoped);
}

/**
 * Emits one of a WirePlumber plugin's action signals, which is how its API is called. Each
 * plugin's module adds the signals at runtime, so GIR has no bindings for them.
 */
function emitPluginAction(
  plugin: Wp.Plugin,
  signal: string,
  args: ReadonlyArray<GObject.Value | string>,
  resultType: bigint,
): GObject.Value {
  const result = new GObject.Value();
  result.init(resultType);

  GObject.signalEmitv(
    [plugin, ...args],
    GObject.signalLookup(signal, getInstanceType(plugin)),
    0,
    result,
  );

  return result;
}

/** A `guint` value, since GTKX turns a plain number into a signed `gint`. */
function uintValue(value: number): GObject.Value {
  const result = new GObject.Value();
  result.init(TYPE_UINT);
  result.setUint(value);
  return result;
}
