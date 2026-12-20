import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  FiberHandle,
  Layer,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import {
  callDBus,
  getSessionBus,
  nameOwnerChanged,
  propertiesChanged,
  subscribeDBusSignal,
  PROPERTIES_INTERFACE,
} from "../dbus/client.ts";
import { readDesktopEntry } from "../desktop-entry.ts";
import { makeArtLoader } from "./art.ts";
import {
  decodeProperties,
  isShown,
  mediaPlayer,
  playerProperties,
  rootProperties,
  sortPlayers,
} from "./parse.ts";
import type { MediaPlaybackStatus, MediaPlayer } from "./parse.ts";

export type { MediaPlaybackStatus, MediaPlayer };

const BUS_NAME_PREFIX = "org.mpris.MediaPlayer2.";
const MPRIS_PATH = "/org/mpris/MediaPlayer2";
const ROOT_INTERFACE = "org.mpris.MediaPlayer2";
const PLAYER_INTERFACE = "org.mpris.MediaPlayer2.Player";
const SHOWN_ROOT_PROPERTIES = new Set(["Identity", "DesktopEntry", "CanRaise"]);
const SHOWN_PLAYER_PROPERTIES = new Set([
  "PlaybackStatus",
  "Metadata",
  "CanControl",
  "CanPlay",
  "CanPause",
  "CanGoPrevious",
  "CanGoNext",
]);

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
>()("hydatos-desktop/services/media/media") {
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
  /** Runs the current art download so skipping to a new track cancels the previous one. */
  readonly artTask: FiberHandle.FiberHandle<void>;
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

          const artChanged = read.player.artUrl !== entry.artUrl;

          if (artChanged) {
            entry.artUrl = read.player.artUrl;
            entry.art = null;
          }

          entry.player = {
            ...read.player,
            appIcon: entry.appIcon,
            art: entry.art,
            lastActiveAt: entry.lastActiveAt,
          };
          publish();

          if (artChanged) {
            if (entry.artUrl === null) {
              yield* FiberHandle.clear(entry.artTask);
            } else {
              yield* showArt(entry, entry.artUrl);
            }
          }
        });

        /** Loads art in the background, cancelling any older download for this player. */
        const showArt = (entry: TrackedPlayer, artUrl: string) =>
          FiberHandle.run(
            entry.artTask,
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
            ),
          );

        const track = Effect.fnUntraced(function* (busName: string) {
          const entryScope = yield* Scope.fork(scope);
          const entry: TrackedPlayer = {
            scope: entryScope,
            artTask: yield* FiberHandle.make<void>().pipe(Scope.provide(entryScope)),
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
  ).pipe(Stream.changes);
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

        const tickIfShown = (shown: ReadonlySet<string>) => (parameters: GLib.Variant) => {
          // Leaves the changed values packed, since only their names matter; skips chatter like
          // `Position`, `Volume`, or `Rate` that the shell doesn't show.
          const [, changed, invalidated] = parameters.deepUnpack<"(sa{sv}as)">();
          const names = [...Object.keys(changed), ...invalidated];

          if (names.some((name) => shown.has(name))) {
            tick();
          }
        };

        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(busName, MPRIS_PATH, ROOT_INTERFACE),
          tickIfShown(SHOWN_ROOT_PROPERTIES),
        );
        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(busName, MPRIS_PATH, PLAYER_INTERFACE),
          tickIfShown(SHOWN_PLAYER_PROPERTIES),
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
  return callDBus(
    bus,
    {
      busName: "org.freedesktop.DBus",
      objectPath: "/org/freedesktop/DBus",
      interfaceName: "org.freedesktop.DBus",
      method: "ListNames",
      replyType: "(as)",
    },
    (reply) => reply.getChildValue(0).recursiveUnpack(),
  ).pipe(
    Effect.flatMap(decodeNames),
    Effect.catch((error) =>
      Effect.logWarning("Can't list media players", Cause.fail(error)).pipe(Effect.as([])),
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
    callDBus(
      bus,
      {
        busName,
        objectPath: MPRIS_PATH,
        interfaceName: PROPERTIES_INTERFACE,
        method: "GetAll",
        parameters: new GLib.Variant("(s)", [interfaceName]),
        replyType: "(a{sv})",
      },
      (reply) => reply.getChildValue(0).recursiveUnpack(),
    ).pipe(Effect.flatMap(decodeProperties));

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
  );
}

/** The icon from a player's desktop entry, or null when it isn't installed or has none. */
function appIcon(desktopEntry: string): Effect.Effect<string | null> {
  return readDesktopEntry(desktopEntry).pipe(Effect.map((entry) => entry?.icon ?? null));
}
