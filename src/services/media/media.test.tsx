import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Exit, FileSystem, Layer, Path, Scope } from "effect";
import { Base64 } from "effect/encoding";
import { FetchHttpClient } from "effect/http";
import { createServer } from "node:http";
import { privateBus } from "../../../tests/fixtures/dbus.ts";
import { fakeMediaPlayer, playingPlayer } from "../../../tests/fixtures/mpris.ts";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import type { NextState } from "../../../tests/fixtures/streams.ts";
import { MAX_ART_BYTES, makeArtLoader } from "./art.ts";
import { Media } from "./media.ts";
import type { MediaPlayer } from "./media.ts";

/**
 * Runs `use` against a Media service on its own connection to the worker's private bus, with a
 * way to wait for its next player list that matches a predicate.
 */
function withMedia<A, E>(
  use: (
    media: Media["Service"],
    nextPlayers: NextState<ReadonlyArray<MediaPlayer>>,
  ) => Effect.Effect<A, E, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const bus = yield* privateBus;

    return yield* Effect.gen(function* () {
      const media = yield* Media;
      const nextPlayers = yield* watchStates(media.players);
      return yield* use(media, nextPlayers);
    }).pipe(Effect.provide(Media.layerOn(bus)));
  });
}

function names(players: ReadonlyArray<MediaPlayer>) {
  return players.map((player) => player.identity);
}

/** A PNG of `width` by 1 opaque red pixels. */
function png(width: number): Uint8Array {
  const pixels = new Uint8Array(width * 4).map((_, index) => (index % 4 === 1 ? 0 : 255));
  const texture = Gdk.MemoryTexture.new(
    width,
    1,
    Gdk.MemoryFormat.R8G8B8A8,
    new GLib.Bytes(pixels),
    width * 4,
  );
  return texture.saveToPngBytes().getData() ?? new Uint8Array();
}

/**
 * Serves `routes` over HTTP on localhost for the scope, counting requests by path, and answers
 * 404 for any other path.
 */
const artServer = Effect.fn("artServer")(function* (routes: Record<string, Uint8Array>) {
  const requests = new Map<string, number>();
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.set(path, (requests.get(path) ?? 0) + 1);
    const body = routes[path];

    if (body === undefined) {
      response.writeHead(404).end();
      return;
    }

    response.writeHead(200, { "Content-Type": "image/png" }).end(body);
  });

  const port = yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(Effect.succeed(typeof address === "object" && address !== null ? address.port : 0));
      });
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

  return { url: (path: string) => `http://127.0.0.1:${port}${path}`, requests };
});

it.live("finds players already on the bus and ones that join, and drops ones that leave", () =>
  Effect.gen(function* () {
    // A child of the test's scope, so the player still quits if the test fails before then.
    const musicScope = yield* Scope.fork(yield* Scope.Scope);
    const music = yield* fakeMediaPlayer("music_discovery", playingPlayer).pipe(
      Scope.provide(musicScope),
    );

    yield* withMedia((_media, nextPlayers) =>
      Effect.gen(function* () {
        const [found] = yield* nextPlayers((players) => players.length === 1);

        yield* fakeMediaPlayer("video_discovery", {
          ...playingPlayer,
          Identity: "Video",
          CanRaise: false,
          PlaybackStatus: "Paused",
          Metadata: { title: "Clip" },
        });
        const both = yield* nextPlayers((players) => players.length === 2);

        yield* Scope.close(musicScope, Exit.void);
        const after = yield* nextPlayers((players) => players.length === 1);

        expect(found).toEqual({
          busName: music.busName,
          identity: "Music",
          appIcon: null,
          canRaise: true,
          status: "playing",
          title: "Song",
          artist: "Band",
          album: "Album",
          artUrl: null,
          art: null,
          canControl: true,
          canPlay: true,
          canPause: true,
          canGoPrevious: true,
          canGoNext: true,
          lastActiveAt: expect.any(Number),
        });
        expect(found?.lastActiveAt).toBeGreaterThan(0);
        expect(names(both)).toEqual(["Music", "Video"]);
        expect(both[1]).toEqual(
          expect.objectContaining({ status: "paused", canRaise: false, artist: null }),
        );
        expect(names(after)).toEqual(["Video"]);
      }),
    );
  }),
);

it.live("hides players that can't be controlled or have nothing loaded, until that changes", () =>
  withMedia((_media, nextPlayers) =>
    Effect.gen(function* () {
      const idle = yield* fakeMediaPlayer("idle_hidden", {
        ...playingPlayer,
        Identity: "Idle",
        PlaybackStatus: "Stopped",
        Metadata: {},
      });
      yield* fakeMediaPlayer("locked_hidden", {
        ...playingPlayer,
        Identity: "Locked",
        CanControl: false,
      });
      yield* fakeMediaPlayer("paused_hidden", {
        ...playingPlayer,
        Identity: "Paused",
        PlaybackStatus: "Paused",
      });
      const before = yield* nextPlayers((players) => names(players).includes("Paused"));

      yield* idle.update({
        PlaybackStatus: "Playing",
        Metadata: { title: "Intro", artist: ["Ada", "Grace"] },
      });
      const playing = yield* nextPlayers((players) => names(players).includes("Idle"));

      yield* idle.update({ Identity: "Renamed" });
      const renamed = yield* nextPlayers((players) => names(players).includes("Renamed"));

      expect(names(before)).toEqual(["Paused"]);
      expect(names(playing)).toEqual(["Idle", "Paused"]);
      expect(playing[0]).toEqual(
        expect.objectContaining({ title: "Intro", artist: "Ada, Grace", album: null }),
      );
      expect(names(renamed)).toEqual(["Renamed", "Paused"]);
    }),
  ),
);

it.live("puts the playing player first, then the most recently played", () =>
  withMedia((_media, nextPlayers) =>
    Effect.gen(function* () {
      const first = yield* fakeMediaPlayer("first_sorting", {
        ...playingPlayer,
        Identity: "First",
      });
      const second = yield* fakeMediaPlayer("second_sorting", {
        ...playingPlayer,
        Identity: "Second",
        PlaybackStatus: "Paused",
      });
      yield* nextPlayers((players) => players.length === 2);

      // Started a moment after the first, so it's clearly the more recent one.
      yield* Effect.sleep("10 millis");
      yield* second.update({ PlaybackStatus: "Playing" });
      const bothPlaying = yield* nextPlayers((players) =>
        players.every((player) => player.status === "playing"),
      );

      yield* second.update({ PlaybackStatus: "Paused" });
      const secondPaused = yield* nextPlayers((players) => players[1]?.status === "paused");

      yield* first.update({ PlaybackStatus: "Paused" });
      const bothPaused = yield* nextPlayers((players) =>
        players.every((player) => player.status === "paused"),
      );

      expect(names(bothPlaying)).toEqual(["Second", "First"]);
      expect(names(secondPaused)).toEqual(["First", "Second"]);
      expect(names(bothPaused)).toEqual(["Second", "First"]);
    }),
  ),
);

it.live("plays, pauses, skips and raises a player, and only logs a player that's gone", () =>
  withMedia((media, nextPlayers) =>
    Effect.gen(function* () {
      const player = yield* fakeMediaPlayer("controls", playingPlayer);
      yield* nextPlayers((players) => players.length === 1);

      yield* media.playPause(player.busName);
      const pauseCall = yield* player.nextCall;
      const [paused] = yield* nextPlayers((players) => players[0]?.status === "paused");

      yield* media.next(player.busName);
      const nextCall = yield* player.nextCall;
      yield* media.previous(player.busName);
      const previousCall = yield* player.nextCall;
      yield* media.raise(player.busName);
      const raiseCall = yield* player.nextCall;

      yield* media.playPause("org.mpris.MediaPlayer2.gone");

      expect([pauseCall, nextCall, previousCall, raiseCall]).toEqual([
        "PlayPause",
        "Next",
        "Previous",
        "Raise",
      ]);
      expect(paused?.lastActiveAt).toBeGreaterThan(0);
    }),
  ),
);

it.live("shows a track's art, without reloading it as the player's other details change", () =>
  withMedia((_media, nextPlayers) =>
    Effect.gen(function* () {
      const artUrl = `data:image/png;base64,${Base64.encode(png(3))}`;
      const player = yield* fakeMediaPlayer("art", {
        ...playingPlayer,
        Metadata: { title: "Song", artUrl },
      });
      const [withArt] = yield* nextPlayers((players) => (players[0]?.art ?? null) !== null);

      yield* player.update({ PlaybackStatus: "Paused" });
      const [paused] = yield* nextPlayers((players) => players[0]?.status === "paused");

      yield* player.update({ Metadata: { title: "Next song" } });
      const [withoutArt] = yield* nextPlayers((players) => players[0]?.title === "Next song");

      expect(withArt?.artUrl).toBe(artUrl);
      expect(withArt?.art?.getWidth()).toBe(3);
      expect(paused?.art).toBe(withArt?.art);
      expect(withoutArt?.art).toBeNull();
    }),
  ),
);

it.live("loads art from files, data URLs and the web once each, and gives up on bad art", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cover = png(2);
    const server = yield* artServer({
      "/cover.png": cover,
      "/huge.png": new Uint8Array(MAX_ART_BYTES + 1),
      "/not-an-image.png": new TextEncoder().encode("<html>"),
    });
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "hydatos-art-" });
    const file = path.join(folder, "cover art.png");
    yield* fs.writeFile(file, cover);

    const loadArt = yield* makeArtLoader();
    const fromFile = yield* loadArt(`file://${encodeURI(file)}`);
    const fromData = yield* loadArt(`data:image/png;base64,${Base64.encode(cover)}`);
    const fromWeb = yield* loadArt(server.url("/cover.png"));
    const again = yield* loadArt(server.url("/cover.png"));
    const failed = yield* Effect.forEach(
      [
        server.url("/huge.png"),
        server.url("/missing.png"),
        server.url("/not-an-image.png"),
        `data:image/png;base64,${Base64.encode(new Uint8Array(MAX_ART_BYTES + 1))}`,
        "file:///nonexistent/cover.png",
        "spotify:image:ab67616d",
      ],
      loadArt,
    );
    yield* loadArt(server.url("/missing.png"));

    expect([fromFile, fromData, fromWeb].map((art) => art?.getWidth())).toEqual([2, 2, 2]);
    expect(again).toBe(fromWeb);
    expect(failed).toEqual([null, null, null, null, null, null]);
    // Failures are kept too, so a broken URL isn't fetched on every metadata change.
    expect(Object.fromEntries(server.requests)).toEqual({
      "/cover.png": 1,
      "/huge.png": 1,
      "/missing.png": 1,
      "/not-an-image.png": 1,
    });
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
);
