import type * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import { Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";

/** Where a player is in its track, from MPRIS's `PlaybackStatus`. */
export type MediaPlaybackStatus = "playing" | "paused" | "stopped";

/** One media player on the session bus, from its MPRIS2 interfaces. */
export type MediaPlayer = {
  /** The player's `org.mpris.MediaPlayer2.*` bus name, which the controls take. */
  readonly busName: string;
  /** The player's name for itself, like "Firefox", or its bus name when it has none. */
  readonly identity: string;
  /** The icon from the player's desktop entry, a themed icon name or a path, if it has one. */
  readonly appIcon: string | null;
  readonly canRaise: boolean;
  readonly status: MediaPlaybackStatus;
  readonly title: string | null;
  /** The track's artists, joined with commas. */
  readonly artist: string | null;
  readonly album: string | null;
  readonly artUrl: string | null;
  /** The track's album art, once it has loaded, or null without any. */
  readonly art: Gdk.Texture | null;
  readonly canControl: boolean;
  readonly canPlay: boolean;
  readonly canPause: boolean;
  readonly canGoPrevious: boolean;
  readonly canGoNext: boolean;
  /**
   * When the player last started playing, in milliseconds since the epoch from Effect's `Clock`,
   * or 0 when it hasn't played since the shell first saw it.
   */
  readonly lastActiveAt: number;
};

/** Reads one property, or undefined when it's missing or isn't the shape the spec gives it. */
function propertyOf<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  const decode = Schema.decodeUnknownOption(schema);
  return (value: unknown): S["Type"] | undefined => Option.getOrUndefined(decode(value));
}

const stringProperty = propertyOf(Schema.String);
const booleanProperty = propertyOf(Schema.Boolean);
// The spec says `as`, and some players send a single string anyway.
const recordProperty = propertyOf(Schema.Record(Schema.String, Schema.Unknown));
const stringsProperty = propertyOf(Schema.Union([Schema.String, Schema.Array(Schema.String)]));

export const decodeProperties = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Unknown),
);

/** Properties of `org.mpris.MediaPlayer2` the shell shows. */
export type RootProperties = {
  readonly Identity: string | undefined;
  readonly DesktopEntry: string | undefined;
  readonly CanRaise: boolean | undefined;
};

/** Properties of `org.mpris.MediaPlayer2.Player` the shell shows, with the track's metadata. */
export type PlayerProperties = {
  readonly PlaybackStatus: string | undefined;
  readonly title: string | undefined;
  readonly artist: string | ReadonlyArray<string> | undefined;
  readonly album: string | undefined;
  readonly artUrl: string | undefined;
  readonly CanControl: boolean | undefined;
  readonly CanPlay: boolean | undefined;
  readonly CanPause: boolean | undefined;
  readonly CanGoPrevious: boolean | undefined;
  readonly CanGoNext: boolean | undefined;
};

/**
 * The root interface's properties from its unpacked `GetAll` reply. A property in the wrong
 * shape reads as left out rather than losing the whole player.
 */
export function rootProperties(properties: { readonly [name: string]: unknown }): RootProperties {
  return {
    Identity: stringProperty(properties["Identity"]),
    DesktopEntry: stringProperty(properties["DesktopEntry"]),
    CanRaise: booleanProperty(properties["CanRaise"]),
  };
}

/** The player interface's properties from its unpacked `GetAll` reply, like `rootProperties`. */
export function playerProperties(properties: {
  readonly [name: string]: unknown;
}): PlayerProperties {
  const metadata: { readonly [key: string]: unknown } =
    recordProperty(properties["Metadata"]) ?? {};

  return {
    PlaybackStatus: stringProperty(properties["PlaybackStatus"]),
    title: stringProperty(metadata["xesam:title"]),
    artist: stringsProperty(metadata["xesam:artist"]),
    album: stringProperty(metadata["xesam:album"]),
    artUrl: stringProperty(metadata["mpris:artUrl"]),
    CanControl: booleanProperty(properties["CanControl"]),
    CanPlay: booleanProperty(properties["CanPlay"]),
    CanPause: booleanProperty(properties["CanPause"]),
    CanGoPrevious: booleanProperty(properties["CanGoPrevious"]),
    CanGoNext: booleanProperty(properties["CanGoNext"]),
  };
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * The player at `busName` from its properties, without its art or `lastActiveAt`, which the
 * service fills in. Missing capabilities read as the spec's defaults: `CanControl` true, the rest
 * false.
 */
export function mediaPlayer(
  busName: string,
  root: RootProperties,
  player: PlayerProperties,
): Omit<MediaPlayer, "appIcon" | "art" | "lastActiveAt"> {
  const artist = typeof player.artist === "string" ? [player.artist] : (player.artist ?? []);

  return {
    busName,
    identity: nonEmpty(root.Identity) ?? busName.replace(/^org\.mpris\.MediaPlayer2\./, ""),
    canRaise: root.CanRaise ?? false,
    status: playbackStatus(player.PlaybackStatus),
    title: nonEmpty(player.title),
    artist: nonEmpty(
      artist
        .map((name) => name.trim())
        .filter((name) => name !== "")
        .join(", "),
    ),
    album: nonEmpty(player.album),
    artUrl: nonEmpty(player.artUrl),
    canControl: player.CanControl ?? true,
    canPlay: player.CanPlay ?? false,
    canPause: player.CanPause ?? false,
    canGoPrevious: player.CanGoPrevious ?? false,
    canGoNext: player.CanGoNext ?? false,
  };
}

function playbackStatus(status: string | undefined): MediaPlaybackStatus {
  switch (status) {
    case "Playing":
      return "playing";
    case "Paused":
      return "paused";
    default:
      return "stopped";
  }
}

/**
 * Whether a player gets a card and the media keys: not ones that can't be controlled, like
 * GNOME Shell, nor stopped ones with nothing loaded, like a player that's open but idle.
 */
export function isShown(player: Pick<MediaPlayer, "canControl" | "status" | "title">): boolean {
  return player.canControl && !(player.status === "stopped" && player.title === null);
}

/**
 * Players in the order the shell shows them: playing ones first, then the most recently
 * played, keeping the order they're given otherwise. The first one is the one the media keys
 * control.
 */
export function sortPlayers<P extends Pick<MediaPlayer, "status" | "lastActiveAt">>(
  players: ReadonlyArray<P>,
): ReadonlyArray<P> {
  return players.toSorted(
    (a, b) =>
      Number(b.status === "playing") - Number(a.status === "playing") ||
      b.lastActiveAt - a.lastActiveAt,
  );
}

/** Where a track's `mpris:artUrl` points, or null for a URL the shell doesn't load. */
export type ArtSource =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "remote"; readonly url: string };

/** The source of an `mpris:artUrl`: a `file://` path, a base64 `data:` image, or an `http(s)://` URL. */
export function artSource(artUrl: string): ArtSource | null {
  const url = URL.parse(artUrl);

  switch (url?.protocol) {
    case "file:": {
      const path = Gio.File.newForUri(artUrl).getPath();
      return path === null ? null : { kind: "file", path };
    }
    case "http:":
    case "https:":
      return { kind: "remote", url: artUrl };
    case "data:":
      return dataUrlBytes(artUrl);
    default:
      return null;
  }
}

/** The bytes of a base64 `data:` URL, or null when it's malformed or not base64. */
function dataUrlBytes(artUrl: string): ArtSource | null {
  const comma = artUrl.indexOf(",");
  const header = artUrl.slice("data:".length, Math.max(comma, 0));

  if (comma === -1 || !header.split(";").includes("base64")) {
    return null;
  }

  const bytes = Base64.decode(artUrl.slice(comma + 1));
  return Result.isSuccess(bytes) ? { kind: "bytes", bytes: bytes.success } : null;
}
