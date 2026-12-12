import { RegistryProvider } from "@effect/atom-react";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import assert from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
import * as Adw from "@gtkx/gi/adw";
import { expect, onTestFinished, test } from "vitest";
import { waitForCollected } from "../../../tests/fixtures/gc.ts";
import { NotificationCenter } from "../../services/notifications/center.ts";
import { DoNotDisturb } from "../../services/notifications/do-not-disturb.ts";
import { Notifications } from "../../services/notifications/notifications.ts";
import type {
  Notification,
  NotificationEvent,
} from "../../services/notifications/notifications.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { NotificationBanner } from "./notification-banner.tsx";

/**
 * Renders the banner with a stand-in notification daemon, which sends notifications on cue and
 * records what the banner tells apps. The daemon's D-Bus side has its own test, and the worker's
 * bus already has the plugin's stand-in daemon on the name. Do Not Disturb stays off.
 */
async function renderBanner(
  options: { monitor?: Gdk.Monitor; areAnimationsEnabled?: boolean } = {},
) {
  const events = Effect.runSync(Queue.unbounded<NotificationEvent>());
  const dnd = Effect.runSync(SubscriptionRef.make(false));
  const told: Array<string> = [];

  // The real notification center, over a stand-in daemon.
  const services = NotificationCenter.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(
          DoNotDisturb,
          DoNotDisturb.of({ changes: SubscriptionRef.changes(dnd), setEnabled: () => Effect.void }),
        ),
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
      <NotificationBanner monitor={options.monitor ?? null} />
    </RegistryProvider>,
    { areAnimationsEnabled: options.areAnimationsEnabled },
  );

  return {
    told,
    send: (id: number, fields: Partial<Notification>) => {
      Queue.offerUnsafe(events, {
        kind: "notified",
        notification: {
          id,
          appName: "Chat",
          image: null,
          summary: `Message ${id}`,
          body: "",
          actions: [],
          hasDefaultAction: false,
          urgency: "normal",
          // Stays until dismissed, so real time can't hide it mid-test.
          expireTimeout: 0,
          transient: false,
          resident: false,
          ...fields,
        },
      });
    },
  };
}

test("pops up one banner at a time, runs its actions, and dismisses it", async () => {
  const { told, send } = await renderBanner();

  send(1, {
    summary: "Ada",
    body: "Lunch at <b>noon</b>?",
    hasDefaultAction: true,
    actions: [
      { key: "reply", label: "Reply" },
      { key: "mute", label: "Mute" },
    ],
  });
  send(2, {
    appName: "Backups",
    summary: "Backup failed",
    urgency: "critical",
    hasDefaultAction: true,
  });

  expect(await screen.findByText("Ada")).toBeVisible();
  expect(screen.getByText("Lunch at noon?")).toBeVisible();
  expect(screen.getByText("Chat · now")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Mute" })).toBeVisible();
  expect(screen.queryByText("Backup failed")).toBeNull();
  // Neither hides on its own, so neither counts down.
  expect(screen.queryByRole(Gtk.AccessibleRole.PROGRESS_BAR)).toBeNull();

  // A click on the banner itself runs its default action, and the next one takes its place.
  await userEvent.click(screen.getByText("Ada"));
  expect(await screen.findByText("Backup failed")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Ada")).toBeNull());
  expect(screen.queryByRole(Gtk.AccessibleRole.PROGRESS_BAR)).toBeNull();

  // The × only dismisses, without running the default action under it.
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByText("Backup failed")).toBeNull());

  expect(told).toEqual(["action 1 default", "closed 1 dismissed", "closed 2 dismissed"]);
});

/** The banner's window, and the box inside it that drops in, fades out and sees the pointer. */
function bannerFrame(text: string) {
  const window = screen.getByText(text).getRoot();
  assert(window instanceof Gtk.Window);
  const frame = window.getChild();
  assert(frame !== null);
  return { window, frame };
}

test("shows on the bar's monitor and counts down a banner that hides on its own", async () => {
  const monitor = Gdk.Display.getDefault()?.getMonitors().getItem(0);
  assert(monitor instanceof Gdk.Monitor);
  const { send } = await renderBanner({ monitor });

  send(1, { expireTimeout: 15_000 });
  await screen.findByText("Message 1");
  const { window } = bannerFrame("Message 1");
  expect(LayerShell.getMonitor(window)?.getConnector()).toBe(monitor.getConnector());
  expect(screen.getByRole(Gtk.AccessibleRole.PROGRESS_BAR, { name: "Time left" })).toBeVisible();

  // With animations off, as in tests, the fade-out finishes straight away and the window goes.
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByText("Message 1")).toBeNull());
  expect(window.getVisible()).toBe(false);
});

/** The banner's expiry bar: its labeled right half, and the left half mirroring it. */
function expiryBar() {
  const right = screen.getByRole(Gtk.AccessibleRole.PROGRESS_BAR, { name: "Time left" });
  assert(right instanceof Gtk.ProgressBar);
  const left = right.getPrevSibling();
  assert(left instanceof Gtk.ProgressBar);
  return { left, right };
}

test("holds the expiry bar under the pointer, with both halves shrinking together", async () => {
  // Tests otherwise run with animations off, which empties the bar at once.
  const { send } = await renderBanner({ areAnimationsEnabled: true });

  // The shortest timeout, so the bar visibly drains within the test.
  send(1, { expireTimeout: 2000 });
  await screen.findByText("Message 1");
  const { left, right } = expiryBar();
  await waitFor(() => expect(right.getFraction()).toBeLessThan(1));

  const { frame } = bannerFrame("Message 1");
  await userEvent.hover(frame);
  const held = right.getFraction();
  await sleep(200);
  expect(right.getFraction()).toBe(held);
  expect(left.getFraction()).toBe(held);
  await userEvent.unhover(frame);
  await waitFor(() => expect(right.getFraction()).toBeLessThan(0.85));
  expect(left.getFraction()).toBe(right.getFraction());
});

test("updates a replaced banner in place, and drops the next one in after the last fades out", async () => {
  const { send } = await renderBanner({ areAnimationsEnabled: true });

  send(1, { expireTimeout: 2000 });
  await screen.findByText("Message 1");
  const { frame } = bannerFrame("Message 1");
  await waitFor(() => expect(expiryBar().right.getFraction()).toBeLessThan(0.9));

  // The app replaces it: same card, no fade, and the countdown starts over.
  send(1, { summary: "Message 1, edited", expireTimeout: 15_000 });
  expect(await screen.findByText("Message 1, edited")).toBeVisible();
  expect(bannerFrame("Message 1, edited").frame).toBe(frame);
  expect(frame.getOpacity()).toBe(1);
  expect(expiryBar().right.getFraction()).toBeGreaterThan(0.9);

  // The next one waits behind it, and only shows once this one has faded out.
  send(2, { expireTimeout: 15_000 });
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" }));
  await waitFor(() => expect(frame.getOpacity()).toBeLessThan(1), { interval: 5 });
  expect(screen.getByText("Message 1, edited")).toBeVisible();
  expect(screen.queryByText("Message 2")).toBeNull();

  expect(await screen.findByText("Message 2")).toBeVisible();
  expect(screen.queryByText("Message 1, edited")).toBeNull();
  const next = bannerFrame("Message 2").frame;
  expect(next).not.toBe(frame);
  await waitFor(() => expect(next.getOpacity()).toBe(1));
  expect(expiryBar().right.getFraction()).toBeGreaterThan(0.9);
});

test("the next banner counts down even when the pointer was over the last one as it went", async () => {
  const { send } = await renderBanner({ areAnimationsEnabled: true });

  send(1, { expireTimeout: 15_000 });
  send(2, { expireTimeout: 2000 });
  await screen.findByText("Message 1");
  await userEvent.hover(bannerFrame("Message 1").frame);
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" }));

  // Its window goes without the pointer ever leaving it, and the next one drops in elsewhere.
  await screen.findByText("Message 2");
  await waitFor(() => expect(screen.queryByText("Message 2")).toBeNull(), { timeout: 4000 });
});

test("lets go of each banner's animations once it has hidden", async () => {
  // Nothing else reaches a banner's fade or expiry bar, so this holds each one's target weakly as
  // it's made, which only its animation holds. Adwaita holds the banner itself only weakly.
  const targets: Array<WeakRef<Adw.PropertyAnimationTarget>> = [];
  const newTarget = Adw.PropertyAnimationTarget.new;
  Adw.PropertyAnimationTarget.new = (object, propertyName) => {
    const target = newTarget(object, propertyName);
    targets.push(new WeakRef(target));
    return target;
  };
  onTestFinished(() => {
    Adw.PropertyAnimationTarget.new = newTarget;
  });
  const { send } = await renderBanner({ areAnimationsEnabled: true });
  let firstBannerTargets = 0;

  for (const id of [1, 2]) {
    send(id, { expireTimeout: 15_000 });
    await screen.findByText(`Message ${id}`);
    await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText(`Message ${id}`)).toBeNull());
    firstBannerTargets ||= targets.length;
  }

  // Its expiry bar and its fade. React holds on to its last render's state until it renders
  // again, so only the first banner's have to be gone.
  expect(firstBannerTargets).toBe(2);

  for (const target of targets.slice(0, firstBannerTargets)) {
    await waitForCollected(target);
  }
});
