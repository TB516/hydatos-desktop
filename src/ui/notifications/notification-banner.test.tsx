import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { expect, test } from "vitest";
import { DoNotDisturb } from "../../services/notifications/do-not-disturb.ts";
import {
  type Notification,
  type NotificationEvent,
  Notifications,
} from "../../services/notifications/notifications.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { NotificationBanner } from "./notification-banner.tsx";

/**
 * Renders the banner with a stand-in notification daemon, which sends notifications on cue and
 * records what the banner tells apps. The daemon's D-Bus side has its own test, and the worker's
 * bus already has the plugin's stand-in daemon on the name. Do Not Disturb stays off.
 */
async function renderBanner() {
  const events = Effect.runSync(Queue.unbounded<NotificationEvent>());
  const dnd = Effect.runSync(SubscriptionRef.make(false));
  const told: Array<string> = [];

  const services = Layer.mergeAll(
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
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, services]]}>
      <NotificationBanner />
    </RegistryProvider>,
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

  // A click on the banner itself runs its default action, and the next one takes its place.
  await userEvent.click(screen.getByText("Ada"));
  expect(await screen.findByText("Backup failed")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Ada")).toBeNull());

  // The × only dismisses, without running the default action under it.
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByText("Backup failed")).toBeNull());

  expect(told).toEqual(["action 1 default", "closed 1 dismissed", "closed 2 dismissed"]);
});
