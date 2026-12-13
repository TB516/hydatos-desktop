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
import { Cause, Deferred, Effect, Queue, Schema, Stream } from "effect";
import { connectScoped } from "../gobject.ts";
import { privacyUses } from "./privacy.ts";
import type { PipewireLink, PipewireNode, PrivacyUse } from "./privacy.ts";

export const SPEAKER_CLASS = "Audio/Sink";
export const MICROPHONE_CLASS = "Audio/Source";
// Filters such as noise suppression offer their own microphone, which can be the default too.
const INPUT_CLASSES = new Set([MICROPHONE_CLASS, "Audio/Source/Virtual"]);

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

export const unavailableState: AudioState = {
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

/** Drops the floating-point noise of the cubic scale, so 0.49999999 reads as 50%. */
export function roundVolume(volume: number): number {
  return Math.round(volume * 10_000) / 10_000;
}

// wp_init can't install its log handlers twice, so it's asked only to set up PipeWire and its
// types, which is safe to repeat. The shell keeps GLib's own log handling.
const WP_INIT_FLAGS = Wp.InitFlags.PIPEWIRE | Wp.InitFlags.SPA_TYPES;

/** The cubic value of `mixer-api`'s `scale` property, the scale `wpctl` and pavucontrol use. */
const CUBIC_VOLUME_SCALE = 1;

/** A WirePlumber call that threw, as a failed connection. */
const unavailable = (error: unknown) =>
  new PipewireUnavailable({ message: error instanceof Error ? error.message : String(error) });

/** Runs WirePlumber calls, which GTKX throws from when one fails, as a failed connection. */
function wireplumber<A>(run: () => A) {
  return Effect.try({
    try: run,
    catch: unavailable,
  });
}

export const connect = Effect.fnUntraced(function* (remote: string | null) {
  const properties = yield* wireplumber(() => {
    Wp.init(WP_INIT_FLAGS);
    const properties = Wp.Properties.newEmpty();

    if (remote !== null) {
      properties.set("remote.name", remote);
    }

    return properties;
  });

  // Effect resumes a waiting fiber right inside the signal that woke it, so closing can start
  // inside a plugin's signal. Yielding first lets the signal finish before the plugin is freed.
  const core = yield* Effect.acquireRelease(
    wireplumber(() => Wp.Core.new(null, null, properties)),
    (core) => Effect.yieldNow.pipe(Effect.andThen(Effect.sync(() => core.disconnect()))),
  );

  if (!(yield* wireplumber(() => core.connect()))) {
    return yield* new PipewireUnavailable({ message: "Couldn't connect to PipeWire" });
  }

  const mixer = yield* loadPlugin(core, "libwireplumber-module-mixer-api", "mixer-api");
  const defaultNodes = yield* loadPlugin(
    core,
    "libwireplumber-module-default-nodes-api",
    "default-nodes-api",
  );

  const objects = yield* wireplumber(() => {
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
    return objects;
  });

  yield* Effect.gen(function* () {
    const installed = yield* Deferred.make<void>();
    yield* connectScoped(objects, () =>
      objects.connect("installed", () => Deferred.doneUnsafe(installed, Effect.void)),
    );
    yield* wireplumber(() => core.installObjectManager(objects));
    yield* Deferred.await(installed);
  }).pipe(Effect.scoped);

  return { core, objects, mixer, defaultNodes } satisfies Connection;
});

const loadPlugin = Effect.fnUntraced(function* (core: Wp.Core, module: string, name: string) {
  yield* Effect.tryPromise({
    try: () => core.loadComponent(module, "module", null, name),
    catch: unavailable,
  });
  const plugin = yield* wireplumber(() => Wp.Plugin.find(core, name));

  if (plugin === null) {
    return yield* new PipewireUnavailable({ message: `WirePlumber has no ${name} plugin` });
  }

  yield* Effect.tryPromise({
    try: () => plugin.activate(Wp.PluginFeatures.ENABLED),
    catch: unavailable,
  });
  return plugin;
});

/**
 * Emits the state now and after every change in PipeWire's graph, volumes or defaults. Signals
 * only tick, and a burst of them reads the state once.
 */
export function watchState(connection: Connection): Stream.Stream<AudioState> {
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
          if (object instanceof Wp.Node && !nodeHandlers.has(object)) {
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
          GObject.signalConnectClosure(
            core,
            "disconnected",
            () => {
              Queue.endUnsafe(queue);
            },
            false,
          ),
        );

        if (!core.isConnected()) {
          Queue.endUnsafe(queue);
          return;
        }

        refresh();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

  // Reads the state after the signal that ticked has finished, never inside it. A binding throw
  // (such as a node disappearing mid-read) is caught so a single glitch doesn't end the stream.
  return ticks.pipe(
    Stream.mapEffect(() =>
      Effect.yieldNow.pipe(
        Effect.andThen(
          wireplumber(() => (core.isConnected() ? readState(connection) : unavailableState)).pipe(
            Effect.catch((error) =>
              Effect.logDebug("Couldn't read PipeWire state", Cause.fail(error)).pipe(
                Effect.as(unavailableState),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

export function readState(connection: Connection): AudioState {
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

export function defaultNodeId(defaultNodes: Wp.Plugin, mediaClass: string): number {
  return emitPluginAction(defaultNodes, "get-default-node", [mediaClass], TYPE_UINT).getUint();
}

/** Sets a node's volume and mute through `mixer-api`, and waits until PipeWire has applied them. */
export function setMixerVolume(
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
export function requestPluginChange<E>(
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
export function emitPluginAction(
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
