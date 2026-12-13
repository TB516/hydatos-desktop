import { RegistryProvider } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Queue, Stream } from "effect";
import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { clickButton } from "../../../../tests/fixtures/clock-panel.tsx";
import { defaultSettingsLayer } from "../../../../tests/fixtures/settings.ts";
import { NotificationCenter } from "../../../services/notifications/center.ts";
import { DoNotDisturb } from "../../../services/notifications/do-not-disturb.ts";
import { Notifications } from "../../../services/notifications/notifications.ts";
import type {
  Notification,
  NotificationEvent,
} from "../../../services/notifications/notifications.ts";
import { TimeZone } from "../../../services/timezone.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { ClockButton } from "./clock-button.tsx";

// Do Not Disturb's state files, one per render, so tests never touch the real one.
const stateHome = mkdtempSync(join(tmpdir(), "hydatos-clock-state-"));

afterAll(() => {
  rmSync(stateHome, { recursive: true, force: true });
});

afterEach(() => {
  vi.useRealTimers();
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
    readDoNotDisturb: () => readFileSync(doNotDisturbPath, "utf8"),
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
  await waitFor(() => expect(JSON.parse(readDoNotDisturb())).toEqual({ enabled: false }));
  expect(toggle.getActive()).toBe(false);
});

test("opens without focusing a notification's ×, so Space can't dismiss it, and Tab reaches it", async () => {
  const { told, send } = await renderWithNotifications();
  send(1, { summary: "Hello" });

  await openClock();
  const dismiss = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" });
  const window = dismiss.getRoot();
  assert(window instanceof Gtk.Window);
  expect(window.getFocus()).toBeInstanceOf(Gtk.Popover);

  await userEvent.keyboard("{Space}");
  expect(told).toEqual([]);

  await userEvent.keyboard("{Tab}");
  expect(window.getFocus()).toBe(dismiss);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("Hello")).toBeNull());
});

test("keeps popover focus so Escape still closes after dismissing a non-last notification", async () => {
  const { send } = await renderWithNotifications();
  send(1, { summary: "First" });
  send(2, { summary: "Second" });

  await openClock();
  const [firstDismiss] = await screen.findAllByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" });
  assert(firstDismiss);

  await userEvent.click(firstDismiss);
  await waitFor(() => expect(screen.queryByText("Second")).toBeNull());
  expect(screen.getByText("First")).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("First")).toBeNull());
});
