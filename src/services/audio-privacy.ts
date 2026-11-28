/** What an app is capturing, as shown by the bar's privacy indicators. */
export type PrivacyKind = "microphone" | "camera" | "screen-share";

/** One app capturing the microphone, the camera or the screen right now. */
export type PrivacyUse = {
  readonly kind: PrivacyKind;
  readonly appName: string;
};

/** The parts of a PipeWire node the privacy indicators look at. */
export type PipewireNode = {
  /** The node's bound id, which links refer to. */
  readonly id: number;
  /** True while the node is processing data, rather than idle or suspended. */
  readonly running: boolean;
  /** PipeWire's properties for the node, such as `media.class`. */
  readonly properties: ReadonlyMap<string, string>;
};

/** A PipeWire link carrying data from one node's output to another node's input. */
export type PipewireLink = {
  readonly outputNodeId: number;
  readonly inputNodeId: number;
};

const KIND_ORDER = ["microphone", "camera", "screen-share"] satisfies ReadonlyArray<PrivacyKind>;

/**
 * Which apps are capturing the microphone, camera or screen. A capture is an app's running input
 * stream linked to a source: an audio source means the microphone, a video source from a device
 * means the camera, and a video source an app or the compositor provides means screen sharing.
 * Idle streams, streams that only read a level meter, and streams recording what a speaker plays
 * are left out. Each app appears once per kind.
 */
export function privacyUses(
  nodes: ReadonlyArray<PipewireNode>,
  links: ReadonlyArray<PipewireLink>,
): ReadonlyArray<PrivacyUse> {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const uses = new Map<string, PrivacyUse>();

  for (const stream of nodes) {
    if (!isActiveCapture(stream)) {
      continue;
    }

    for (const link of links) {
      if (link.inputNodeId !== stream.id) {
        continue;
      }

      const source = nodesById.get(link.outputNodeId);
      const kind = source === undefined ? null : captureKind(source);

      if (kind === null) {
        continue;
      }

      const appName = streamAppName(stream);
      uses.set(`${kind}\n${appName}`, { kind, appName });
    }
  }

  return [...uses.values()].toSorted(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.appName.localeCompare(b.appName),
  );
}

function isActiveCapture(node: PipewireNode): boolean {
  const mediaClass = node.properties.get("media.class") ?? "";

  if (!node.running || !mediaClass.startsWith("Stream/Input/")) {
    return false;
  }

  // Level meters, like pavucontrol's, and recordings of a speaker's output capture no one.
  return (
    node.properties.get("stream.monitor") !== "true" &&
    node.properties.get("stream.capture.sink") !== "true"
  );
}

function captureKind(source: PipewireNode): PrivacyKind | null {
  const mediaClass = source.properties.get("media.class") ?? "";

  if (mediaClass.startsWith("Audio/Source") || mediaClass === "Audio/Duplex") {
    return "microphone";
  }

  if (mediaClass === "Video/Source") {
    // Cameras come from a device monitor (V4L2 or libcamera). Screencasts are streams the
    // compositor, or a portal backend, offers as a source, so they have no device behind them.
    return source.properties.has("device.api") ? "camera" : "screen-share";
  }

  return null;
}

function streamAppName(stream: PipewireNode): string {
  const { properties } = stream;

  return (
    properties.get("application.name") ??
    properties.get("application.process.binary") ??
    properties.get("node.description") ??
    properties.get("node.name") ??
    `PipeWire node ${stream.id}`
  );
}
