import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gio from "@gtkx/gi/gio";
import * as GioUnix from "@gtkx/gi/giounix";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Clock, Context, Effect, Exit, Layer, Queue, Schema, Scope, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  callDBus,
  getSessionBus,
  nameOwnerChanged,
  propertiesChanged,
  subscribeDBusSignal,
} from "../dbus.ts";
import { makeArtLoader } from "./art.ts";
import {
  decodeProperties,
  isShown,
  type MediaPlaybackStatus,
  type MediaPlayer,
  mediaPlayer,
  playerProperties,
  rootProperties,
  sortPlayers,
} from "./parse.ts";

export type { MediaPlaybackStatus, MediaPlayer };

const BUS_NAME_PREFIX = "org.mpris.MediaPlayer2.";
const MPRIS_PATH = "/org/mpris/MediaPlayer2";
const ROOT_INTERFACE = "org.mpris.MediaPlayer2";
const PLAYER_INTERFACE = "org.mpris.MediaPlayer2.Player";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";

const decodeNames = Schema.decodeUnknownEffect(Schema.Array(Schema.String));

type LoadArt = (artUrl: string) => Effect.Effect<Gdk.Texture | null>;

const makeMedia = Effect.fnUntraced(function* (connect: Effect.Effect<Gio.DBusConnection | null>) {
  const loadArt = yield* makeArtLoader();

  /** Calls `method` on a player, logging a failure instead of returning it. */
  const control = (interfaceName: string, method: string) =>
    Effect.fn(`Media.${method}`)(function* (busName: string) {
      const bus = yield* connect;

      if (bus === null) {
        return yield* Effect.logWarning("No session bus to reach media players on");
      }

      yield* callDBus(bus, { busName, objectPath: MPRIS_PATH, interfaceName, method }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("A media player didn't respond", Cause.fail(error)).pipe(
            Effect.annotateLogs({ busName, method }),
          ),
        ),
      );
    });

  return Media.of({
    players: Stream.unwrap(
      connect.pipe(
        Effect.map((bus) => (bus === null ? Stream.succeed([]) : watchPlayers(bus, loadArt))),
      ),
    ),
    playPause: control(PLAYER_INTERFACE, "PlayPause"),
    next: control(PLAYER_INTERFACE, "Next"),
    previous: control(PLAYER_INTERFACE, "Previous"),
    raise: control(ROOT_INTERFACE, "Raise"),
  });
});

/**
 * Media players on the session bus, through their MPRIS2 interfaces, and controls for them.
 * Building it touches no D-Bus: players are followed while something follows `players`.
 */
export class Media extends Context.Service<
  Media,
  {
    /**
     * The players worth showing, playing ones first and then the most recently played, then
     * the new list after every change. Players that can't be controlled, and stopped ones with
     * no track, are left out.
     */
    readonly players: Stream.Stream<ReadonlyArray<MediaPlayer>>;
    /** Plays or pauses the player at `busName`. Failures go to the journal. */
    readonly playPause: (busName: string) => Effect.Effect<void>;
    /** Skips to the player's next track. Failures go to the journal. */
    readonly next: (busName: string) => Effect.Effect<void>;
    /** Goes back to the player's previous track. Failures go to the journal. */
    readonly previous: (busName: string) => Effect.Effect<void>;
    /** Brings the player's window to the front. Failures go to the journal. */
    readonly raise: (busName: string) => Effect.Effect<void>;
  }
>()("hydatos-shell/Media") {
  /** Follows players on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(Media, makeMedia(Effect.succeed(bus))).pipe(
      Layer.provide(FetchHttpClient.layer),
    );
  }

  static readonly layer = Layer.effect(Media, makeMedia(getSessionBus)).pipe(
    Layer.provide(FetchHttpClient.layer),
  );
}

/** A player being followed, until its scope closes, with what the shell remembers about it. */
type TrackedPlayer = {
  readonly scope: Scope.Closeable;
  player: MediaPlayer | null;
  lastActiveAt: number;
  /** The art URL whose texture `art` holds, or is loading. */
  artUrl: string | null;
  art: Gdk.Texture | null;
  /** The desktop entry whose icon `appIcon` holds, so it's only looked up when it changes. */
  desktopEntry: string | null;
  appIcon: string | null;
};

/**
 * Follows every `org.mpris.MediaPlayer2.*` name on the bus, reading each player when it
 * appears and after each of its `PropertiesChanged`, and stops following one when it leaves.
 */
function watchPlayers(
  bus: Gio.DBusConnection,
  loadArt: LoadArt,
): Stream.Stream<ReadonlyArray<MediaPlayer>> {
  return Stream.callback<ReadonlyArray<MediaPlayer>>(
    (output) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const tracked = new Map<string, TrackedPlayer>();

        const publish = () => {
          const players = [...tracked.values()].flatMap((entry) =>
            entry.player !== null && isShown(entry.player) ? [entry.player] : [],
          );
          Queue.offerUnsafe(output, sortPlayers(players));
        };

        const update = Effect.fnUntraced(function* (entry: TrackedPlayer, read: PlayerRead) {
          const wasPlaying = entry.player?.status === "playing";
          const status = read.player.status;

          if (status === "playing" && !wasPlaying) {
            entry.lastActiveAt = yield* Clock.currentTimeMillis;
          }

          if (read.desktopEntry !== entry.desktopEntry) {
            entry.desktopEntry = read.desktopEntry;
            entry.appIcon = read.desktopEntry === null ? null : yield* appIcon(read.desktopEntry);
          }

          if (read.player.artUrl !== entry.artUrl) {
            entry.artUrl = read.player.artUrl;
            entry.art = null;

            if (entry.artUrl !== null) {
              yield* showArt(entry, entry.artUrl);
            }
          }

          entry.player = {
            ...read.player,
            appIcon: entry.appIcon,
            art: entry.art,
            lastActiveAt: entry.lastActiveAt,
          };
          publish();
        });

        /** Loads art in the background, so a slow download never holds up the track's title. */
        const showArt = (entry: TrackedPlayer, artUrl: string) =>
          loadArt(artUrl).pipe(
            Effect.flatMap((art) =>
              Effect.sync(() => {
                if (entry.artUrl !== artUrl || entry.player === null) {
                  return;
                }

                entry.art = art;
                entry.player = { ...entry.player, art };
                publish();
              }),
            ),
            Effect.forkIn(entry.scope),
          );

        const track = Effect.fnUntraced(function* (busName: string) {
          const entry: TrackedPlayer = {
            scope: yield* Scope.fork(scope),
            player: null,
            lastActiveAt: 0,
            artUrl: null,
            art: null,
            desktopEntry: null,
            appIcon: null,
          };
          tracked.set(busName, entry);

          yield* watchPlayer(bus, busName).pipe(
            // Reads after the signal that ticked has finished, never inside it.
            Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readPlayer(bus, busName)))),
            Stream.runForEach((read) => (read === null ? Effect.void : update(entry, read))),
            Effect.forkIn(entry.scope),
          );
        });

        const follow = Effect.fnUntraced(function* (names: ReadonlyArray<string>) {
          const players = names.filter((name) => name.startsWith(BUS_NAME_PREFIX));

          for (const [busName, entry] of tracked) {
            if (!players.includes(busName)) {
              tracked.delete(busName);
              yield* Scope.close(entry.scope, Exit.void);
            }
          }

          for (const busName of players) {
            if (!tracked.has(busName)) {
              yield* track(busName);
            }
          }

          publish();
        });

        yield* watchNames(bus).pipe(
          Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(listNames(bus)))),
          Stream.runForEach(follow),
          Effect.forkScoped,
        );
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/** Ticks now and whenever a player's name appears on the bus or leaves it. */
function watchNames(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        yield* subscribeDBusSignal(bus, nameOwnerChanged(null), (parameters) => {
          const [name] = parameters.deepUnpack<"(sss)">();

          if (name.startsWith(BUS_NAME_PREFIX)) {
            Queue.offerUnsafe(queue, undefined);
          }
        });

        Queue.offerUnsafe(queue, undefined);
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/** Ticks now and after each `PropertiesChanged` on either of the player's interfaces. */
function watchPlayer(bus: Gio.DBusConnection, busName: string): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(busName, MPRIS_PATH, ROOT_INTERFACE),
          tick,
        );
        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(busName, MPRIS_PATH, PLAYER_INTERFACE),
          tick,
        );
        // Re-read if the bus name changes owner without being dropped in between.
        yield* subscribeDBusSignal(bus, nameOwnerChanged(busName), (parameters) => {
          const [, , newOwner] = parameters.deepUnpack<"(sss)">();

          if (newOwner !== "") {
            tick();
          }
        });

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/** Every name on the bus, or none when the bus can't list them. */
function listNames(bus: Gio.DBusConnection): Effect.Effect<ReadonlyArray<string>> {
  return callDBus(bus, {
    busName: "org.freedesktop.DBus",
    objectPath: "/org/freedesktop/DBus",
    interfaceName: "org.freedesktop.DBus",
    method: "ListNames",
    replyType: "(as)",
  }).pipe(
    Effect.flatMap((reply) => decodeNames(reply.getChildValue(0).recursiveUnpack())),
    Effect.catch((error) =>
      Effect.logWarning("Can't list media players", Cause.fail(error)).pipe(Effect.as([])),
    ),
    // A GTKX binding that throws is a defect, which would otherwise end the stream.
    Effect.catchDefect((defect) =>
      Effect.logWarning("Can't list media players", Cause.die(defect)).pipe(Effect.as([])),
    ),
  );
}

/** One read of a player, before the shell adds what it remembers. */
type PlayerRead = {
  readonly player: Omit<MediaPlayer, "appIcon" | "art" | "lastActiveAt">;
  readonly desktopEntry: string | null;
};

/** Reads both of a player's interfaces, or null when it's gone or can't be read. */
function readPlayer(bus: Gio.DBusConnection, busName: string): Effect.Effect<PlayerRead | null> {
  const getAll = (interfaceName: string) =>
    callDBus(bus, {
      busName,
      objectPath: MPRIS_PATH,
      interfaceName: PROPERTIES_INTERFACE,
      method: "GetAll",
      parameters: new GLib.Variant("(s)", [interfaceName]),
      replyType: "(a{sv})",
    }).pipe(Effect.flatMap((reply) => decodeProperties(reply.getChildValue(0).recursiveUnpack())));

  return Effect.gen(function* () {
    const root = rootProperties(yield* getAll(ROOT_INTERFACE));
    const player = playerProperties(yield* getAll(PLAYER_INTERFACE));
    const desktopEntry = root.DesktopEntry?.trim() ?? "";

    return {
      player: mediaPlayer(busName, root, player),
      desktopEntry: desktopEntry === "" ? null : desktopEntry,
    };
  }).pipe(
    Effect.catch((error) =>
      Effect.logDebug("A media player is unreadable", Cause.fail(error)).pipe(Effect.as(null)),
    ),
    // A GTKX binding that throws is a defect, which would otherwise end the stream.
    Effect.catchDefect((defect) =>
      Effect.logWarning("A media player is unreadable", Cause.die(defect)).pipe(Effect.as(null)),
    ),
  );
}

/** The icon from a player's desktop entry, or null when it isn't installed or has none. */
function appIcon(desktopEntry: string): Effect.Effect<string | null> {
  return Effect.sync(() => {
    const icon = GioUnix.DesktopAppInfo.new(`${desktopEntry}.desktop`)?.getIcon()?.toString();
    return icon === undefined || icon === "" ? null : icon;
  }).pipe(
    // A GTKX binding that throws is a defect, which would otherwise end the stream.
    Effect.catchDefect((defect) =>
      Effect.logDebug("A media player's desktop entry is unreadable", Cause.die(defect)).pipe(
        Effect.as(null),
      ),
    ),
  );
}
