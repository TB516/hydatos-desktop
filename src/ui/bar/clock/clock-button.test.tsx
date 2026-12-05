import { RegistryProvider } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Gtk from "@gtkx/gi/gtk";
import { fireEvent, getController, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Exit, Layer, Queue, Scope, Stream } from "effect";
import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import {
  type FakePlayerState,
  fakeMediaPlayer,
  playingPlayer,
} from "../../../../tests/fixtures/mpris.ts";
import { NotificationCenter } from "../../../services/notifications/center.ts";
import { DoNotDisturb } from "../../../services/notifications/do-not-disturb.ts";
import {
  type Notification,
  type NotificationEvent,
  Notifications,
} from "../../../services/notifications/notifications.ts";
import { TimeZone } from "../../../services/timezone.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { ClockButton } from "./clock-button.tsx";
import { defaultSettingsLayer } from "../../../../tests/fixtures/settings.ts";

const playerScopes: Array<Scope.Closeable> = [];
// Do Not Disturb's state files, one per render, so tests never touch the real one.
const stateHome = mkdtempSync(join(tmpdir(), "hydatos-clock-state-"));

afterAll(() => {
  rmSync(stateHome, { recursive: true, force: true });
});

afterEach(async () => {
  vi.useRealTimers();

  for (const scope of playerScopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

async function openClockPanel() {
  // Only the date is faked: the popover needs real timers to close.
  vi.useFakeTimers({ now: new Date("2026-11-20T12:00:00.000Z"), toFake: ["Date"] });
  await render(
    <RegistryProvider>
      <ClockButton />
    </RegistryProvider>,
  );
  const clock = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 12:00 PM" });
  await userEvent.click(clock);
  await screen.findByText("No Notifications");
  return clock;
}

// The date header stays mounted as a button, becoming interactive only away from today's month.
const todayButtonName = "Friday November 20, 2026";

function getTodayButton() {
  return screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: todayButtonName });
}

function clickButton(name: string) {
  return screen
    .findByRole(Gtk.AccessibleRole.BUTTON, { name })
    .then((button) => userEvent.click(button));
}

test("shows the time, keeps it current, and opens a calendar that changes month", async () => {
  // Half a second before the minute, which findBy queries advance past as they poll.
  vi.useFakeTimers({ now: new Date("2026-11-20T15:07:59.500Z") });
  await render(
    <RegistryProvider>
      <ClockButton />
    </RegistryProvider>,
  );

  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 3:07 PM" });
  const clock = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 3:08 PM" });

  await userEvent.click(clock);

  expect(await screen.findByText("No Notifications")).toBeVisible();
  expect(screen.getByText("November")).toBeVisible();
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Next month" }));
  expect(await screen.findByText("December")).toBeVisible();
});

test("zooms out to pick a year and then a month", async () => {
  await openClockPanel();

  await clickButton("November");
  await clickButton("2026");
  expect(await screen.findByText("2020 – 2029")).toBeVisible();
  await clickButton("Next decade");
  expect(await screen.findByText("2030 – 2039")).toBeVisible();
  await clickButton("2031");
  await clickButton("Mar");

  expect(await screen.findByText("March 2031")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Next month" })).toBeVisible();
});

test("turns the date into a button back to today once the calendar leaves today's month", async () => {
  await openClockPanel();
  expect(getTodayButton().getCanTarget()).toBe(false);
  expect(getTodayButton().getFocusable()).toBe(false);

  await clickButton("Next month");
  await screen.findByText("December");
  expect(getTodayButton().getCanTarget()).toBe(true);
  await clickButton(todayButtonName);
  await screen.findByText("November");
  expect(getTodayButton().getCanTarget()).toBe(false);
  expect(getTodayButton().getFocusable()).toBe(false);

  // Zooming out on today's month leaves it too.
  await clickButton("November");
  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "2026" });
  expect(getTodayButton().getCanTarget()).toBe(true);
  await clickButton(todayButtonName);
  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "November" })).toBeVisible();
  expect(getTodayButton().getCanTarget()).toBe(false);

  // Focus stays inside the popover after clicking Today, so Escape still closes it.
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());
});

test("pages through the current view with the scroll wheel", async () => {
  await openClockPanel();
  let calendar: Gtk.Widget | null = screen.getByText("November");
  while (calendar !== null && !calendar.hasCssClass("hydatos-calendar")) {
    calendar = calendar.getParent();
  }
  assert(calendar);
  const scroll = getController(calendar, Gtk.EventControllerScroll);

  await fireEvent(scroll, "scroll", 0, 1);
  expect(await screen.findByText("December")).toBeVisible();

  await clickButton("December");
  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "2026" });
  await fireEvent(scroll, "scroll", 0, -1);
  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "2025" })).toBeVisible();
});

test("opens fresh on today's month each time, and Escape closes from years view", async () => {
  const clock = await openClockPanel();
  await clickButton("Next month");
  await clickButton("December");
  await clickButton("2026");
  expect(await screen.findByText("2020 – 2029")).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());
  await userEvent.click(clock);

  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "November" })).toBeVisible();
  expect(getTodayButton().getCanTarget()).toBe(false);
});

/**
 * Renders the clock with a stand-in notification daemon, which sends notifications on cue and
 * records what the panel tells apps. The daemon's D-Bus side has its own test, and the worker's
 * bus already has the plugin's stand-in daemon on the name. Do Not Disturb is the real one, on a
 * temporary state file holding `doNotDisturb`, as a previous session would have left it.
 */
async function renderWithNotifications({ doNotDisturb = false } = {}) {
  vi.useFakeTimers({ now: new Date("2026-11-20T12:00:00.000Z"), toFake: ["Date"] });
  const doNotDisturbPath = join(mkdtempSync(join(stateHome, "render-")), "do-not-disturb.json");
  writeFileSync(doNotDisturbPath, JSON.stringify({ enabled: doNotDisturb }));
  const events = Effect.runSync(Queue.unbounded<NotificationEvent>());
  const told: Array<string> = [];

  // The real notification center, over a stand-in daemon.
  const services = NotificationCenter.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        defaultSettingsLayer,
        TimeZone.layer,
        DoNotDisturb.layerAt(doNotDisturbPath).pipe(Layer.provide(NodeServices.layer)),
        Layer.succeed(
          Notifications,
          Notifications.of({
            events: Stream.fromQueue(events),
            close: (id, reason) => Effect.sync(() => told.push(`closed ${id} ${reason}`)),
            invokeAction: (id, key) => Effect.sync(() => told.push(`action ${id} ${key}`)),
            send: () => Effect.void,
          }),
        ),
      ),
    ),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, services]]}>
      <ClockButton />
    </RegistryProvider>,
  );

  return {
    readDoNotDisturb: (): unknown => JSON.parse(readFileSync(doNotDisturbPath, "utf8")),
    told,
    send: (id: number, fields: Partial<Notification>) => {
      Queue.offerUnsafe(events, { kind: "notified", notification: notification(id, fields) });
    },
  };
}

function notification(id: number, fields: Partial<Notification>): Notification {
  return {
    id,
    appName: "Chat",
    image: null,
    summary: `Message ${id}`,
    body: "",
    actions: [],
    hasDefaultAction: false,
    urgency: "normal",
    transient: false,
    resident: false,
    expireTimeout: -1,
    ...fields,
  };
}

function openClock() {
  return clickButton("Nov 20 12:00 PM");
}

test("lists notifications in the panel, dismisses and clears them, and dots the clock while unseen", async () => {
  const { told, send } = await renderWithNotifications();

  send(1, { appName: "Backups", summary: "Backup failed", body: "exit code <b>1</b>" });
  send(2, { summary: "Ada", body: "Lunch?", actions: [{ key: "reply", label: "Reply" }] });
  const dot = await screen.findByRole(Gtk.AccessibleRole.IMG, { name: "Unseen notifications" });
  expect(dot).toBeVisible();
  expect([dot.getWidth(), dot.getHeight()]).toEqual([5, 5]);

  await openClock();
  expect(await screen.findByText("Backup failed")).toBeVisible();
  // Only a live banner counts down to hiding.
  expect(screen.queryByRole(Gtk.AccessibleRole.PROGRESS_BAR, { name: "Time left" })).toBeNull();
  expect(screen.getByText("exit code 1")).toBeVisible();
  expect(screen.getByText("Backups · now")).toBeVisible();
  expect(screen.getByText("Ada")).toBeVisible();
  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.IMG, { name: "Unseen notifications" })).toBeNull(),
  );

  await clickButton("Reply");
  await waitFor(() => expect(screen.queryByText("Ada")).toBeNull());
  await clickButton("Dismiss");
  expect(await screen.findByText("No Notifications")).toBeVisible();

  // Dismissing the last notification keeps keyboard focus inside the popover, so Escape closes it.
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());

  // Reopen, send another while open (seen right away), clear it, and verify Escape still closes.
  await openClock();
  send(3, { summary: "Build passed" });
  expect(await screen.findByText("Build passed")).toBeVisible();
  await clickButton("Clear");
  expect(await screen.findByText("No Notifications")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Clear" }).getCanTarget()).toBe(false);

  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());

  expect(screen.queryByRole(Gtk.AccessibleRole.IMG, { name: "Unseen notifications" })).toBeNull();
  expect(told).toEqual([
    "action 2 reply",
    "closed 2 dismissed",
    "closed 1 dismissed",
    "closed 3 dismissed",
  ]);
});

test("shows Do Not Disturb on the clock in place of the dot, and turns it off from the panel", async () => {
  // Left on by the previous session.
  const { readDoNotDisturb, send } = await renderWithNotifications({ doNotDisturb: true });
  send(1, { summary: "Quietly" });

  expect(
    await screen.findByRole(Gtk.AccessibleRole.IMG, { name: "Do Not Disturb is on" }),
  ).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.IMG, { name: "Unseen notifications" })).toBeNull();

  const clockButton = screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 12:00 PM" });
  const widthWithDnd = clockButton.getWidth();

  await openClock();
  expect(await screen.findByText("Quietly")).toBeVisible();
  const toggle = await screen.findByRole(Gtk.AccessibleRole.SWITCH, { name: "Do Not Disturb" });
  assert(toggle instanceof Gtk.Switch);
  expect(toggle.getActive()).toBe(true);
  await userEvent.click(toggle);

  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.IMG, { name: "Do Not Disturb is on" })).toBeNull(),
  );
  // Reserving the indicator slot keeps the clock button's width fixed so the popover doesn't shift.
  expect(clockButton.getWidth()).toBe(widthWithDnd);
  await waitFor(() => expect(readDoNotDisturb()).toEqual({ enabled: false }));
  expect(toggle.getActive()).toBe(false);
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
