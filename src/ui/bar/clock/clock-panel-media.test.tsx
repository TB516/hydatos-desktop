import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Exit, Scope } from "effect";
import assert from "node:assert";
import { afterEach, expect, test, vi } from "vitest";
import { clickButton, openClockPanel } from "../../../../tests/fixtures/clock-panel.tsx";
import { fakeMediaPlayer, playingPlayer } from "../../../../tests/fixtures/mpris.ts";
import type { FakePlayerState } from "../../../../tests/fixtures/mpris.ts";

const playerScopes: Array<Scope.Closeable> = [];

afterEach(async () => {
  vi.useRealTimers();

  for (const scope of playerScopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

/**
 * Starts a stand-in media player on the worker's bus, which the real `Media` service follows,
 * until the test ends or the returned `quit` runs.
 */
async function startPlayer(name: string, state: FakePlayerState) {
  const scope = Scope.makeUnsafe();
  playerScopes.push(scope);
  const player = await Effect.runPromise(fakeMediaPlayer(name, state).pipe(Scope.provide(scope)));

  return {
    ...player,
    update: (changes: Partial<FakePlayerState>) => Effect.runSync(player.update(changes)),
    nextCall: () => Effect.runPromise(player.nextCall),
    quit: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

const longTitle = "A song with a title far too long to fit beside the controls in the panel";
const music: FakePlayerState = {
  ...playingPlayer,
  Metadata: { title: longTitle, artist: ["Band"] },
};
const video: FakePlayerState = {
  ...playingPlayer,
  Identity: "Video",
  CanRaise: false,
  PlaybackStatus: "Paused",
  Metadata: { title: "Clip" },
  CanGoPrevious: false,
  CanGoNext: false,
};

function getButtons(name: string) {
  return screen.getAllByRole(Gtk.AccessibleRole.BUTTON, { name });
}

test("shows a media card per player above the notifications, only while there are players", async () => {
  await openClockPanel();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Play" })).toBeNull();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Next" })).toBeNull();

  const musicPlayer = await startPlayer("music_card", music);
  const videoPlayer = await startPlayer("video_card", video);
  expect(await screen.findByText(longTitle)).toBeVisible();
  expect(await screen.findByText("Clip")).toBeVisible();
  expect(screen.getByText("Band · Music")).toBeVisible();
  expect(screen.getByText("Video")).toBeVisible();
  expect(getButtons("Pause")).toHaveLength(1);
  expect(getButtons("Play")).toHaveLength(1);

  // The playing player comes first. Controls a player doesn't support stay put but can't be
  // clicked or focused.
  const [musicNext, videoNext] = getButtons("Next");
  expect([musicNext?.getCanTarget(), videoNext?.getCanTarget()]).toEqual([true, false]);
  expect(videoNext?.getFocusable()).toBe(false);
  expect(getButtons("Previous")[1]?.getCanTarget()).toBe(false);

  // A long title ellipsizes instead of widening the panel's 400px column.
  let column: Gtk.Widget | null = screen.getByText(longTitle);
  while (column !== null && column.getSizeRequest()[0] !== 400) {
    column = column.getParent();
  }
  assert(column);
  expect(column.getWidth()).toBe(400);

  await musicPlayer.quit();
  await videoPlayer.quit();
  await waitFor(() => expect(screen.queryByText("Clip")).toBeNull());
  expect(screen.queryByText(longTitle)).toBeNull();
  expect(screen.getByText("No Notifications")).toBeVisible();
});

test("plays, pauses and skips from the card, keeping Escape working as controls change", async () => {
  const player = await startPlayer("music_controls", music);
  await openClockPanel();

  await clickButton("Pause");
  expect(await player.nextCall()).toBe("PlayPause");
  await clickButton("Play");
  expect(await player.nextCall()).toBe("PlayPause");
  await clickButton("Previous");
  expect(await player.nextCall()).toBe("Previous");
  await clickButton("Next");
  expect(await player.nextCall()).toBe("Next");

  // The player runs out of next tracks while its button still has keyboard focus.
  player.update({ CanGoNext: false });
  await waitFor(() => expect(getButtons("Next")[0]?.getCanTarget()).toBe(false));

  // Focus Pause, then quit the player completely — Escape must still close the popover.
  await clickButton("Pause");
  expect(await player.nextCall()).toBe("PlayPause");
  await player.quit();
  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Play" })).toBeNull(),
  );

  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());
});

test("raises a player and closes the panel when its track is clicked", async () => {
  await startPlayer("video_raise", video);
  const player = await startPlayer("music_raise", music);
  await openClockPanel();

  const videoInfo = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Clip Video" });
  expect(videoInfo.getCanTarget()).toBe(false);
  await clickButton(`${longTitle} Band · Music`);

  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());
  expect(await player.nextCall()).toBe("Raise");
});
