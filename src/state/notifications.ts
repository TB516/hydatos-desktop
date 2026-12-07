import { Effect, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { NotificationCenter } from "../services/notifications/center.ts";
import type { NotificationCenterState } from "../services/notifications/center.ts";
import { DoNotDisturb } from "../services/notifications/do-not-disturb.ts";
import { shellRuntime } from "./runtime.ts";
import { moduleEnabled } from "./settings.ts";

export {
  bannerDuration,
  type NotificationCenterState,
  type ShellNotification,
} from "../services/notifications/center.ts";
export type {
  NotificationImage,
  NotificationPixels,
} from "../services/notifications/notifications.ts";

/**
 * The notification list, banner, unseen dot and Do Not Disturb, updated as they change. It runs
 * the notification center while something reads it, which the shell does through
 * `shownNotifications` only while the notifications module is on, so turning the module off stops
 * the daemon and gives up its bus name.
 */
export const notificationState = shellRuntime.atom(
  Stream.unwrap(NotificationCenter.useSync((center) => center.state)),
);

const noNotifications: NotificationCenterState = {
  notifications: [],
  banner: null,
  unseen: false,
  doNotDisturb: false,
};

/**
 * `notificationState`, empty until it's ready, or null while the notifications module is off.
 * Reading it never starts the daemon while the module is off.
 */
export const shownNotifications = Atom.make((get): NotificationCenterState | null => {
  if (!get(moduleEnabled("notifications"))) {
    return null;
  }

  return AsyncResult.getOrElse(get(notificationState), () => noNotifications);
});

/**
 * True once the shell's notification daemon has finished requesting its bus name, or immediately
 * while the notifications module is off (so reading it never starts the daemon when off).
 */
export const notificationDaemonReady = Atom.make(
  (get) => !get(moduleEnabled("notifications")) || AsyncResult.isSuccess(get(notificationState)),
);

// Each control runs to the end, so one click never cancels another.

/** Dismisses one notification. */
export const dismissNotification = shellRuntime.fn(
  Effect.fn("dismissNotification")(function* (id: number) {
    const center = yield* NotificationCenter;
    yield* center.dismiss(id);
  }),
  { concurrent: true },
);

/** Dismisses every notification. */
export const clearNotifications = shellRuntime.fn(
  Effect.fn("clearNotifications")(function* () {
    const center = yield* NotificationCenter;
    yield* center.clear;
  }),
  { concurrent: true },
);

/** Invokes one of a notification's actions, or its `default` action for a click on it. */
export const invokeNotificationAction = shellRuntime.fn(
  Effect.fn("invokeNotificationAction")(function* (input: {
    readonly id: number;
    readonly key: string;
  }) {
    const center = yield* NotificationCenter;
    yield* center.invokeAction(input.id, input.key);
  }),
  { concurrent: true },
);

/** Tells the notifications a clock panel opened or closed. */
export const setNotificationsPanelOpen = shellRuntime.fn(
  Effect.fn("setNotificationsPanelOpen")(function* (open: boolean) {
    const center = yield* NotificationCenter;
    yield* center.setPanelOpen(open);
  }),
  { concurrent: true },
);

/** Tells the notifications whether the pointer is over the banner. */
export const setNotificationBannerHovered = shellRuntime.fn(
  Effect.fn("setNotificationBannerHovered")(function* (hovered: boolean) {
    const center = yield* NotificationCenter;
    yield* center.setBannerHovered(hovered);
  }),
  { concurrent: true },
);

/** Turns Do Not Disturb on or off. */
export const setDoNotDisturb = shellRuntime.fn(
  Effect.fn("setDoNotDisturb")(function* (enabled: boolean) {
    const doNotDisturb = yield* DoNotDisturb;
    yield* doNotDisturb.setEnabled(enabled);
  }),
  { concurrent: true },
);
