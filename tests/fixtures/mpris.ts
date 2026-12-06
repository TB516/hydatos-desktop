// A stand-in media player on the test worker's private D-Bus. Real players need a display and
// their own toolkits, so this one serves the parts of MPRIS2 the shell reads and calls, and
// plays and pauses on `PlayPause` the way real players do.

import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Queue } from "effect";
import { type DBusInterfaceSpec, exportDBusObject } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const MPRIS_PATH = "/org/mpris/MediaPlayer2";

const rootInterface = {
  name: "org.mpris.MediaPlayer2",
  methods: [{ name: "Raise", args: [] }],
  properties: [
    { name: "Identity", type: "s", access: "read" },
    { name: "DesktopEntry", type: "s", access: "read" },
    { name: "CanRaise", type: "b", access: "read" },
  ],
} as const satisfies DBusInterfaceSpec;

const playerInterface = {
  name: "org.mpris.MediaPlayer2.Player",
  methods: [
    { name: "PlayPause", args: [] },
    { name: "Next", args: [] },
    { name: "Previous", args: [] },
  ],
  properties: [
    { name: "PlaybackStatus", type: "s", access: "read" },
    { name: "Metadata", type: "a{sv}", access: "read" },
    { name: "CanControl", type: "b", access: "read" },
    { name: "CanPlay", type: "b", access: "read" },
    { name: "CanPause", type: "b", access: "read" },
    { name: "CanGoPrevious", type: "b", access: "read" },
    { name: "CanGoNext", type: "b", access: "read" },
  ],
} as const satisfies DBusInterfaceSpec;

/** The stand-in's track, with the parts of MPRIS metadata the shell reads. */
export type FakeTrack = {
  readonly title?: string;
  readonly artist?: ReadonlyArray<string>;
  readonly album?: string;
  readonly artUrl?: string;
};

/** What the stand-in player shows, with MPRIS's property names. */
export type FakePlayerState = {
  readonly Identity: string;
  readonly DesktopEntry: string;
  readonly CanRaise: boolean;
  readonly PlaybackStatus: "Playing" | "Paused" | "Stopped";
  readonly Metadata: FakeTrack;
  readonly CanControl: boolean;
  readonly CanPlay: boolean;
  readonly CanPause: boolean;
  readonly CanGoPrevious: boolean;
  readonly CanGoNext: boolean;
};

/** A playing player that can do everything, for tests to change what they need. */
export const playingPlayer: FakePlayerState = {
  Identity: "Music",
  DesktopEntry: "",
  CanRaise: true,
  PlaybackStatus: "Playing",
  Metadata: { title: "Song", artist: ["Band"], album: "Album" },
  CanControl: true,
  CanPlay: true,
  CanPause: true,
  CanGoPrevious: true,
  CanGoNext: true,
};

/** A method the shell called on the stand-in player. */
export type FakePlayerCall = "Raise" | "PlayPause" | "Next" | "Previous";

function metadataVariant(track: FakeTrack): GLib.Variant {
  const entries: Record<string, GLib.Variant> = {
    "mpris:trackid": new GLib.Variant("o", "/org/hydatos/track/1"),
  };

  if (track.title !== undefined) {
    entries["xesam:title"] = new GLib.Variant("s", track.title);
  }

  if (track.artist !== undefined) {
    entries["xesam:artist"] = new GLib.Variant("as", [...track.artist]);
  }

  if (track.album !== undefined) {
    entries["xesam:album"] = new GLib.Variant("s", track.album);
  }

  if (track.artUrl !== undefined) {
    entries["mpris:artUrl"] = new GLib.Variant("s", track.artUrl);
  }

  return new GLib.Variant("a{sv}", entries);
}

function propertyVariant(state: FakePlayerState, name: keyof FakePlayerState): GLib.Variant {
  switch (name) {
    case "Identity":
    case "DesktopEntry":
    case "PlaybackStatus":
      return new GLib.Variant("s", state[name]);
    case "Metadata":
      return metadataVariant(state.Metadata);
    default:
      return new GLib.Variant("b", state[name]);
  }
}

/**
 * Starts the stand-in player for the scope on its own connection, owning
 * `org.mpris.MediaPlayer2.<name>` once its objects are exported. Closing the scope is like the
 * player quitting.
 */
export const fakeMediaPlayer = Effect.fn("fakeMediaPlayer")(function* (
  name: string,
  initial: FakePlayerState,
) {
  const bus = yield* privateBus;
  const busName = `org.mpris.MediaPlayer2.${name}`;
  const calls = yield* Queue.unbounded<FakePlayerCall>();
  let state = initial;

  /** Changes the state and sends `PropertiesChanged` for each interface it touched. */
  const apply = (changes: Partial<FakePlayerState>) => {
    state = { ...state, ...changes };

    for (const spec of [rootInterface, playerInterface]) {
      const values: Record<string, GLib.Variant> = {};

      for (const property of spec.properties) {
        if (property.name in changes) {
          values[property.name] = propertyVariant(state, property.name);
        }
      }

      if (Object.keys(values).length > 0) {
        bus.emitSignal(
          null,
          MPRIS_PATH,
          "org.freedesktop.DBus.Properties",
          "PropertiesChanged",
          new GLib.Variant("(sa{sv}as)", [spec.name, values, []]),
        );
      }
    }
  };

  const record =
    (call: FakePlayerCall, effect?: () => void) =>
    (_parameters: GLib.Variant, invocation: Gio.DBusMethodInvocation) => {
      Queue.offerUnsafe(calls, call);
      effect?.();
      invocation.returnValue(null);
    };

  yield* exportDBusObject(
    bus,
    MPRIS_PATH,
    rootInterface,
    { Raise: record("Raise") },
    { get: (property) => propertyVariant(state, property), set: () => {} },
  );
  yield* exportDBusObject(
    bus,
    MPRIS_PATH,
    playerInterface,
    {
      PlayPause: record("PlayPause", () =>
        apply({ PlaybackStatus: state.PlaybackStatus === "Playing" ? "Paused" : "Playing" }),
      ),
      Next: record("Next"),
      Previous: record("Previous"),
    },
    { get: (property) => propertyVariant(state, property), set: () => {} },
  );
  yield* ownBusName(bus, busName);

  return {
    busName,
    /** Changes what the player shows, telling the shell like a real player would. */
    update: (changes: Partial<FakePlayerState>) => Effect.sync(() => apply(changes)),
    /** The next method the shell calls on the player. */
    nextCall: Queue.take(calls).pipe(Effect.timeout("2 seconds")),
  };
});
