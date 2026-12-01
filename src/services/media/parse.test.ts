import { expect, test } from "vitest";
import {
  artSource,
  isShown,
  mediaPlayer,
  playerProperties,
  rootProperties,
  sortPlayers,
} from "./parse.ts";

const BUS_NAME = "org.mpris.MediaPlayer2.spotify";

test("reads a player's identity, track and capabilities", () => {
  const player = mediaPlayer(
    BUS_NAME,
    rootProperties({ Identity: "Spotify", DesktopEntry: "spotify", CanRaise: true }),
    playerProperties({
      PlaybackStatus: "Playing",
      Metadata: {
        "mpris:trackid": "/com/spotify/track/1",
        "xesam:title": "Song",
        "xesam:artist": ["Ada", " ", "Grace"],
        "xesam:album": "Album",
        "mpris:artUrl": "https://i.scdn.co/image/cover",
      },
      CanPlay: true,
      CanPause: true,
      CanGoPrevious: false,
      CanGoNext: true,
    }),
  );

  expect(player).toEqual({
    busName: BUS_NAME,
    identity: "Spotify",
    canRaise: true,
    status: "playing",
    title: "Song",
    artist: "Ada, Grace",
    album: "Album",
    artUrl: "https://i.scdn.co/image/cover",
    canControl: true,
    canPlay: true,
    canPause: true,
    canGoPrevious: false,
    canGoNext: true,
  });
});

test("reads missing or misshapen properties as left out, with the spec's defaults", () => {
  const player = mediaPlayer(
    "org.mpris.MediaPlayer2.mpv.instance42",
    rootProperties({ Identity: "  ", CanRaise: "yes" }),
    playerProperties({
      PlaybackStatus: "Buffering",
      Metadata: { "xesam:title": "  ", "xesam:artist": "Solo", "xesam:album": 7 },
      CanControl: 1,
    }),
  );

  expect(player).toEqual(
    expect.objectContaining({
      identity: "mpv.instance42",
      canRaise: false,
      status: "stopped",
      title: null,
      artist: "Solo",
      album: null,
      artUrl: null,
      canControl: true,
      canPlay: false,
      canPause: false,
    }),
  );
  expect(playerProperties({ Metadata: "not a dictionary" }).title).toBeUndefined();
});

test("hides players that can't be controlled, and stopped ones with nothing loaded", () => {
  expect(isShown({ canControl: true, status: "paused", title: null })).toBe(true);
  expect(isShown({ canControl: true, status: "stopped", title: "Song" })).toBe(true);
  expect(isShown({ canControl: true, status: "stopped", title: null })).toBe(false);
  expect(isShown({ canControl: false, status: "playing", title: "Song" })).toBe(false);
});

test("puts playing players first, then the most recently played", () => {
  const players = [
    { name: "never played", status: "paused", lastActiveAt: 0 },
    { name: "paused earlier", status: "paused", lastActiveAt: 100 },
    { name: "playing earlier", status: "playing", lastActiveAt: 200 },
    { name: "paused later", status: "stopped", lastActiveAt: 300 },
    { name: "playing later", status: "playing", lastActiveAt: 400 },
    { name: "also never played", status: "paused", lastActiveAt: 0 },
  ] as const;

  expect(sortPlayers(players).map((player) => player.name)).toEqual([
    "playing later",
    "playing earlier",
    "paused later",
    "paused earlier",
    "never played",
    "also never played",
  ]);
});

test("finds where a track's art comes from", () => {
  expect(artSource("file:///home/ada/Music/Cover%20Art.png")).toEqual({
    kind: "file",
    path: "/home/ada/Music/Cover Art.png",
  });
  expect(artSource("https://i.scdn.co/image/ab67616d")).toEqual({
    kind: "remote",
    url: "https://i.scdn.co/image/ab67616d",
  });
  expect(artSource("http://localhost:8080/cover.jpg")).toEqual({
    kind: "remote",
    url: "http://localhost:8080/cover.jpg",
  });
  expect(artSource("data:image/png;base64,iVBORw0K")).toEqual({
    kind: "bytes",
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
  });

  for (const unsupported of [
    "",
    "cover.png",
    "/home/ada/cover.png",
    "ftp://example.com/cover.png",
    "data:image/svg+xml,<svg/>",
    "data:image/png;base64,not base64!",
  ]) {
    expect(artSource(unsupported)).toBeNull();
  }
});
