import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  PubSub,
  RcRef,
  Schema,
  Stream,
} from "effect";
import { callDBus, getSessionBus } from "../dbus/client.ts";
import { exportDBusObject } from "../dbus/server.ts";
import type { DBusInterfaceSpec } from "../dbus/server.ts";
import { readKnownHints, readNotification } from "./parse.ts";
import type {
  Notification,
  NotificationAction,
  NotificationImage,
  NotificationPixels,
  NotificationUrgency,
  NotifyCall,
} from "./parse.ts";

/** The bus refused a signal the daemon sent. */
class SignalNotSent extends Schema.TaggedError<SignalNotSent, { readonly brand: unique symbol }>()(
  "SignalNotSent",
  {
    cause: Schema.Defect(),
  },
) {}

export type {
  Notification,
  NotificationAction,
  NotificationImage,
  NotificationPixels,
  NotificationUrgency,
};

const NOTIFICATIONS_BUS_NAME = "org.freedesktop.Notifications";
const NOTIFICATIONS_PATH = "/org/freedesktop/Notifications";
const SHELL_APP_ID = "io.github.TB516.HydatosShell";
/** Ids are 32-bit and never 0, which means "a new notification" in `replaces_id`. */
const MAX_ID = 0xff_ff_ff_ff;

/** The `org.freedesktop.Notifications` daemon the shell serves while no other one does. */
const notificationsInterface = {
  name: NOTIFICATIONS_BUS_NAME,
  methods: [
    {
      name: "Notify",
      args: [
        { name: "app_name", type: "s", direction: "in" },
        { name: "replaces_id", type: "u", direction: "in" },
        { name: "app_icon", type: "s", direction: "in" },
        { name: "summary", type: "s", direction: "in" },
        { name: "body", type: "s", direction: "in" },
        { name: "actions", type: "as", direction: "in" },
        { name: "hints", type: "a{sv}", direction: "in" },
        { name: "expire_timeout", type: "i", direction: "in" },
        { name: "id", type: "u", direction: "out" },
      ],
    },
    { name: "CloseNotification", args: [{ name: "id", type: "u", direction: "in" }] },
    { name: "GetCapabilities", args: [{ name: "capabilities", type: "as", direction: "out" }] },
    {
      name: "GetServerInformation",
      args: [
        { name: "name", type: "s", direction: "out" },
        { name: "vendor", type: "s", direction: "out" },
        { name: "version", type: "s", direction: "out" },
        { name: "spec_version", type: "s", direction: "out" },
      ],
    },
  ],
  signals: [
    {
      name: "NotificationClosed",
      args: [
        { name: "id", type: "u" },
        { name: "reason", type: "u" },
      ],
    },
    {
      name: "ActionInvoked",
      args: [
        { name: "id", type: "u" },
        { name: "action_key", type: "s" },
      ],
    },
  ],
} as const satisfies DBusInterfaceSpec;

const capabilities = ["actions", "body", "body-markup", "icon-static", "persistence"];
const serverInformation: [string, string, string, string] = [
  "Hydatos Shell",
  "Hydatos",
  "0.1",
  "1.2",
];

/** Why a notification closed, as `NotificationClosed` numbers them. */
const closeReasons = { expired: 1, dismissed: 2, closed: 3, undefined: 4 } as const;

/** Why a notification closed: its banner timed out, the user dismissed it, or its app closed it. */
export type NotificationCloseReason = keyof typeof closeReasons;

/** A new or replaced notification from an app, or an app closing one of its notifications. */
export type NotificationEvent =
  | { readonly kind: "notified"; readonly notification: Notification }
  | { readonly kind: "closed"; readonly id: number };

/** A notification the shell sends about itself. */
export type DesktopNotification = {
  readonly summary: string;
  readonly body?: string | undefined;
  readonly iconName?: string | undefined;
};

const makeNotifications = Effect.fnUntraced(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
) {
  const calls = yield* PubSub.unbounded<
    | { readonly kind: "notify"; readonly call: NotifyCall }
    | { readonly kind: "closed"; readonly id: number }
  >();
  // The ids apps can still replace or close, and the last one handed out.
  const openIds = new Set<number>();
  let lastId = 0;

  const emit = Effect.fnUntraced(function* (signal: string, parameters: GLib.Variant) {
    const bus = yield* connect;

    yield* Effect.try({
      try: () =>
        bus?.emitSignal(null, NOTIFICATIONS_PATH, NOTIFICATIONS_BUS_NAME, signal, parameters),
      catch: (cause) => new SignalNotSent({ cause }),
    }).pipe(Effect.ignore({ log: "Warn", message: `Sending ${signal} failed` }));
  });

  // The daemon serves while anything follows the notifications, shared by every follower.
  const daemon = yield* RcRef.make({
    acquire: Effect.gen(function* () {
      const bus = yield* connect;

      if (bus === null) {
        return;
      }

      // Clear tracked open IDs when the daemon stops so turning the notifications module off and
      // back on doesn't leave stale IDs behind for a fresh NotificationCenter.
      yield* Effect.addFinalizer(() => Effect.sync(() => openIds.clear()));

      yield* exportDBusObject(bus, NOTIFICATIONS_PATH, notificationsInterface, {
        Notify: (parameters, invocation) => {
          const appName = parameters.getChildValue(0).getString()[0];
          const replacesId = parameters.getChildValue(1).getUint32();
          const appIcon = parameters.getChildValue(2).getString()[0];
          const summary = parameters.getChildValue(3).getString()[0];
          const body = parameters.getChildValue(4).getString()[0];
          const actions = parameters.getChildValue(5).getStrv();
          const hints = readKnownHints(parameters.getChildValue(6));
          const expireTimeout = parameters.getChildValue(7).getInt32();

          // Like GNOME Shell, a `replaces_id` that's already gone gets a new notification.
          let id = replacesId;

          if (!openIds.has(id)) {
            lastId = lastId >= MAX_ID ? 1 : lastId + 1;
            id = lastId;
          }

          openIds.add(id);
          invocation.returnValue(new GLib.Variant("(u)", [id]));
          PubSub.publishUnsafe(calls, {
            kind: "notify",
            call: { id, appName, appIcon, summary, body, actions, hints, expireTimeout },
          });
        },
        CloseNotification: (parameters, invocation) => {
          const [id] = parameters.deepUnpack<"(u)">();
          invocation.returnValue(null);

          if (!openIds.delete(id)) {
            return;
          }

          bus.emitSignal(
            null,
            NOTIFICATIONS_PATH,
            NOTIFICATIONS_BUS_NAME,
            "NotificationClosed",
            new GLib.Variant("(uu)", [id, closeReasons.closed]),
          );
          PubSub.publishUnsafe(calls, { kind: "closed", id });
        },
        GetCapabilities: (_parameters, invocation) => {
          invocation.returnValue(new GLib.Variant("(as)", [capabilities]));
        },
        GetServerInformation: (_parameters, invocation) => {
          invocation.returnValue(new GLib.Variant("(ssss)", serverInformation));
        },
      });

      // Asks for the name without replacing anyone, so while another daemon like Noctalia's has
      // it the bus keeps the request queued, and hands the name over when that daemon exits.
      // Wait for the initial name request to settle (either we took the name or queued behind
      // another daemon), so startup notifications sent right after `events` starts reach a daemon.
      const settled = yield* Deferred.make<void>();
      const settle = () => {
        Deferred.doneUnsafe(settled, Exit.void);
      };

      yield* Effect.acquireRelease(
        Effect.sync(() =>
          Gio.busOwnNameOnConnection(
            bus,
            NOTIFICATIONS_BUS_NAME,
            Gio.BusNameOwnerFlags.NONE,
            settle,
            settle,
          ),
        ),
        (ownerId) => Effect.sync(() => Gio.busUnownName(ownerId)),
      );

      yield* Deferred.await(settled).pipe(Effect.timeoutOption(Duration.seconds(1)));
    }),
  });

  return Notifications.of({
    events: Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the daemon starts, so no call slips between them.
        const subscription = yield* PubSub.subscribe(calls);
        yield* RcRef.get(daemon);

        return Stream.fromSubscription(subscription).pipe(
          // Reads after the call that published it has finished, never inside it.
          Stream.mapEffect((event) =>
            Effect.yieldNow.pipe(
              Effect.andThen(
                event.kind === "notify"
                  ? readNotification(event.call).pipe(
                      Effect.map((notification): NotificationEvent => ({
                        kind: "notified",
                        notification,
                      })),
                    )
                  : Effect.succeed(event),
              ),
            ),
          ),
        );
      }),
    ),

    close: Effect.fn("Notifications.close")(function* (
      id: number,
      reason: NotificationCloseReason,
    ) {
      if (!openIds.delete(id)) {
        return;
      }

      yield* emit("NotificationClosed", new GLib.Variant("(uu)", [id, closeReasons[reason]]));
    }),

    invokeAction: Effect.fn("Notifications.invokeAction")(function* (id: number, key: string) {
      if (!openIds.has(id)) {
        return;
      }

      yield* emit("ActionInvoked", new GLib.Variant("(us)", [id, key]));
    }),

    send: Effect.fn("Notifications.send")(function* (notification: DesktopNotification) {
      const bus = yield* connect;

      if (bus === null) {
        return yield* Effect.logWarning("No session bus to send a desktop notification on");
      }

      yield* callDBus(bus, {
        busName: NOTIFICATIONS_BUS_NAME,
        objectPath: NOTIFICATIONS_PATH,
        interfaceName: NOTIFICATIONS_BUS_NAME,
        method: "Notify",
        parameters: new GLib.Variant("(susssasa{sv}i)", [
          "Hydatos Shell",
          0,
          notification.iconName ?? "",
          notification.summary,
          notification.body ?? "",
          [],
          { "desktop-entry": new GLib.Variant("s", SHELL_APP_ID) },
          -1,
        ]),
        replyType: "(u)",
        timeoutMs: 5000,
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Failed to send desktop notification", Cause.fail(error)),
        ),
      );
    }),
  });
});

/**
 * Desktop notifications. While `events` is followed, it serves `org.freedesktop.Notifications`
 * on the session bus whenever no other daemon does, and reports what apps send and close. The
 * shell's own notifications go through `send`, to whichever daemon has the name.
 */
export class Notifications extends Context.Service<
  Notifications,
  {
    /** Every notification apps send or replace, and every one they close, from now on. */
    readonly events: Stream.Stream<NotificationEvent>;
    /** Tells the app its notification closed, unless it already did. */
    readonly close: (id: number, reason: NotificationCloseReason) => Effect.Effect<void>;
    /** Tells the app the user picked one of its notification's actions. */
    readonly invokeAction: (id: number, key: string) => Effect.Effect<void>;
    /** Sends a notification, logging a warning instead of failing if no daemon is running. */
    readonly send: (notification: DesktopNotification) => Effect.Effect<void>;
  }
>()("hydatos-desktop/services/notifications/notifications") {
  /** Serves and sends notifications on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(Notifications, makeNotifications(Effect.succeed(bus)));
  }

  static readonly layer = Layer.effect(Notifications, makeNotifications(getSessionBus));
}
