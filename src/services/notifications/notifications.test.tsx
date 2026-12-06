import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Queue, Schedule } from "effect";
import type { Cause, Scope } from "effect";
import { ownBus } from "../../../tests/fixtures/dbus.ts";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import type { NextState } from "../../../tests/fixtures/streams.ts";
import { callDBus, subscribeDBusSignal } from "../dbus/client.ts";
import { Notifications } from "./notifications.ts";
import type { NotificationEvent } from "./notifications.ts";

const NAME = "org.freedesktop.Notifications";
const PATH = "/org/freedesktop/Notifications";

type Signal =
  | { readonly signal: "NotificationClosed"; readonly id: number; readonly reason: number }
  | { readonly signal: "ActionInvoked"; readonly id: number; readonly key: string };

/**
 * Runs `use` against the daemon on a bus of the test's own, since the worker's bus already has
 * the plugin's stand-in daemon on the name, with a connection for a stand-in app that sees the
 * daemon's signals. Waits until the daemon has the name.
 */
function withDaemon<A, E>(
  use: (context: {
    readonly notifications: Notifications["Service"];
    readonly nextEvent: NextState<NotificationEvent>;
    readonly app: Gio.DBusConnection;
    readonly nextSignal: Effect.Effect<Signal, Cause.TimeoutError>;
  }) => Effect.Effect<A, E, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const bus = yield* ownBus;
    const daemonBus = yield* bus.connect;
    const app = yield* bus.connect;
    const signals = yield* Queue.unbounded<Signal>();

    yield* subscribeDBusSignal(
      app,
      { sender: NAME, interfaceName: NAME, member: "NotificationClosed", objectPath: PATH },
      (parameters) => {
        const [id, reason] = parameters.deepUnpack<"(uu)">();
        Queue.offerUnsafe(signals, { signal: "NotificationClosed", id, reason });
      },
    );
    yield* subscribeDBusSignal(
      app,
      { sender: NAME, interfaceName: NAME, member: "ActionInvoked", objectPath: PATH },
      (parameters) => {
        const [id, key] = parameters.deepUnpack<"(us)">();
        Queue.offerUnsafe(signals, { signal: "ActionInvoked", id, key });
      },
    );

    return yield* Effect.gen(function* () {
      const notifications = yield* Notifications;
      const nextEvent = yield* watchStates(notifications.events);

      // The daemon asks for the name once followed, and the bus gives it a moment later.
      yield* callApp(app, "GetServerInformation").pipe(
        Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 100 }),
      );

      return yield* use({
        notifications,
        nextEvent,
        app,
        nextSignal: Queue.take(signals).pipe(Effect.timeout("5 seconds")),
      });
    }).pipe(Effect.provide(Notifications.layerOn(daemonBus)));
  }).pipe(Effect.provide(NodeServices.layer));
}

/** Calls the daemon from the stand-in app, returning the unpacked reply. */
function callApp(app: Gio.DBusConnection, method: string, parameters?: GLib.Variant) {
  const call = { busName: NAME, objectPath: PATH, interfaceName: NAME, method };
  return callDBus(app, parameters === undefined ? call : { ...call, parameters }).pipe(
    Effect.map((reply) => reply.recursiveUnpack()),
  );
}

/** Sends a notification from the stand-in app, the way libnotify does, and returns its id. */
function notify(
  app: Gio.DBusConnection,
  notification: {
    readonly appName?: string;
    readonly replacesId?: number;
    readonly appIcon?: string;
    readonly summary: string;
    readonly body?: string;
    readonly actions?: ReadonlyArray<string>;
    readonly hints?: Record<string, GLib.Variant>;
    readonly expireTimeout?: number;
  },
) {
  return callDBus(app, {
    busName: NAME,
    objectPath: PATH,
    interfaceName: NAME,
    method: "Notify",
    parameters: new GLib.Variant("(susssasa{sv}i)", [
      notification.appName ?? "Chat",
      notification.replacesId ?? 0,
      notification.appIcon ?? "",
      notification.summary,
      notification.body ?? "",
      [...(notification.actions ?? [])],
      notification.hints ?? {},
      notification.expireTimeout ?? -1,
    ]),
    replyType: "(u)",
  }).pipe(Effect.map((reply) => reply.deepUnpack<"(u)">()[0]));
}

function notified(event: NotificationEvent) {
  return event.kind === "notified" ? event.notification : null;
}

it.live("reads what apps send: markup, actions, urgency, hints and images", () =>
  withDaemon(({ app, nextEvent }) =>
    Effect.gen(function* () {
      const capabilities = yield* callApp(app, "GetCapabilities");
      const information = yield* callApp(app, "GetServerInformation");

      const pixels = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0]);
      const id = yield* notify(app, {
        appIcon: "mail-unread-symbolic",
        summary: "Ada <3",
        body: 'Hi <b>there <i>you</b> &amp; <a href="https://x.test">me</a><img src="x.png"/> & 1 < 2 <ada@x.test> Vec<String> a<b and c>d &#0;',
        actions: [
          "default",
          "Open",
          "reply",
          "Reply",
          "mark",
          "Mark Read",
          "mute",
          "Mute",
          "x",
          "Extra",
        ],
        hints: {
          urgency: new GLib.Variant("y", 2),
          transient: new GLib.Variant("b", true),
          resident: new GLib.Variant("b", true),
          // Three bytes a pixel without padding, so the rows end two bytes short of 8.
          "image-data": new GLib.Variant("(iiibiiay)", [2, 1, 8, false, 8, 3, pixels]),
        },
        expireTimeout: 7000,
      });
      const chat = notified(yield* nextEvent((event) => notified(event)?.id === id));

      // A broken image falls back to the app icon, and a path to an image file.
      const broken = yield* notify(app, {
        appIcon: "file:///usr/share/pixmaps/chat.png",
        summary: "Broken",
        hints: {
          "image-data": new GLib.Variant("(iiibiiay)", [4, 4, 16, true, 8, 4, pixels]),
          urgency: new GLib.Variant("y", 0),
        },
      });
      const fallback = notified(yield* nextEvent((event) => notified(event)?.id === broken));

      expect(capabilities).toEqual([
        ["actions", "body", "body-markup", "icon-static", "persistence"],
      ]);
      expect(information).toEqual(["Hydatos Shell", "Hydatos", "0.1", "1.2"]);
      expect(chat).toEqual({
        id,
        appName: "Chat",
        image: {
          kind: "pixels",
          width: 2,
          height: 1,
          rowstride: 8,
          hasAlpha: false,
          bytes: pixels,
        },
        summary: "Ada <3",
        body: "Hi <b>there <i>you</i></b> &amp; me &amp; 1 &lt; 2 &lt;ada@x.test&gt; Vec&lt;String&gt; a&lt;b and c&gt;d ",
        actions: [
          { key: "reply", label: "Reply" },
          { key: "mark", label: "Mark Read" },
          { key: "mute", label: "Mute" },
        ],
        hasDefaultAction: true,
        urgency: "critical",
        transient: true,
        resident: true,
        expireTimeout: 7000,
      });
      expect(fallback).toMatchObject({
        image: { kind: "file", path: "/usr/share/pixmaps/chat.png" },
        actions: [],
        hasDefaultAction: false,
        urgency: "low",
        transient: false,
        expireTimeout: -1,
      });
    }),
  ),
);

it.live("replaces, closes and answers for notifications, and sends the shell's own", () =>
  withDaemon(({ notifications, app, nextEvent, nextSignal }) =>
    Effect.gen(function* () {
      const first = yield* notify(app, { summary: "Downloading", actions: ["open", "Open"] });
      yield* nextEvent((event) => notified(event)?.id === first);

      const replaced = yield* notify(app, { replacesId: first, summary: "Downloaded" });
      const update = yield* nextEvent((event) => notified(event)?.summary === "Downloaded");

      yield* notifications.invokeAction(first, "open");
      const invoked = yield* nextSignal;
      yield* notifications.close(first, "dismissed");
      const dismissed = yield* nextSignal;

      // A notification that's gone can't be replaced, so it comes back as a new one.
      const again = yield* notify(app, { replacesId: first, summary: "Downloaded again" });
      yield* callApp(app, "CloseNotification", new GLib.Variant("(u)", [again]));
      const closedByApp = yield* nextSignal;
      const closedEvent = yield* nextEvent((event) => event.kind === "closed");

      yield* notifications.send({ summary: "Backup failed", body: "exit code 1" });
      const own = notified(
        yield* nextEvent((event) => notified(event)?.summary === "Backup failed"),
      );

      expect(replaced).toBe(first);
      expect(notified(update)?.id).toBe(first);
      expect(invoked).toEqual({ signal: "ActionInvoked", id: first, key: "open" });
      expect(dismissed).toEqual({ signal: "NotificationClosed", id: first, reason: 2 });
      expect(again).not.toBe(first);
      expect(closedByApp).toEqual({ signal: "NotificationClosed", id: again, reason: 3 });
      expect(closedEvent).toEqual({ kind: "closed", id: again });
      expect(own).toMatchObject({ appName: "Hydatos Shell", body: "exit code 1" });
    }),
  ),
);
