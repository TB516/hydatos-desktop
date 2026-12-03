import { Clock, Effect, Fiber, Scope, Stream, SubscriptionRef } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { DoNotDisturb } from "../services/notifications/do-not-disturb.ts";
import {
  type Notification,
  type NotificationImage,
  type NotificationPixels,
  Notifications,
} from "../services/notifications/notifications.ts";
import { shellRuntime } from "./runtime.ts";
import { moduleEnabled } from "./settings.ts";

export type { NotificationImage, NotificationPixels };

/** How many notifications the list keeps, dropping the oldest past it. */
const MAX_LISTED = 50;
/** How many banners wait behind the one showing. Critical ones always wait. */
const MAX_WAITING = 3;
const DEFAULT_BANNER_MS = 4_000;
const MIN_BANNER_MS = 2_000;
const MAX_BANNER_MS = 15_000;

/** A notification as the shell shows it, with when it arrived. */
export type ShellNotification = Notification & {
  /** Milliseconds since the epoch, from Effect's `Clock`. */
  readonly receivedAt: number;
};

/** Everything the notification UI shows. */
export type NotificationCenterState = {
  /** Newest first. Transient notifications only ever show as banners. */
  readonly notifications: ReadonlyArray<ShellNotification>;
  /** The banner showing at the top of the screen, if any. */
  readonly banner: ShellNotification | null;
  /** True once a notification arrives, until the clock panel opens or the list is cleared. */
  readonly unseen: boolean;
  readonly doNotDisturb: boolean;
};

/** Controls for the notification center, each applied before it returns. */
export type NotificationCenter = {
  readonly state: SubscriptionRef.SubscriptionRef<NotificationCenterState>;
  /** Removes a notification, telling its app the user dismissed it. */
  readonly dismiss: (id: number) => Effect.Effect<void>;
  /** Removes every notification, as dismissed, and clears the unseen dot. */
  readonly clear: Effect.Effect<void>;
  /** Invokes an action, then removes the notification unless it's resident. */
  readonly invokeAction: (id: number, key: string) => Effect.Effect<void>;
  /**
   * Counts a clock panel opening or closing. While one is open, only critical notifications
   * show as banners, and opening one clears the unseen dot.
   */
  readonly setPanelOpen: (open: boolean) => Effect.Effect<void>;
  /** Pauses the banner's timer while the pointer is over it, and resumes it after. */
  readonly setBannerHovered: (hovered: boolean) => Effect.Effect<void>;
};

/**
 * Follows the notifications apps send, for the current scope, and keeps the list and the
 * GNOME-style banner queue: one banner at a time, up to three waiting with critical ones ahead,
 * each hiding after 4 seconds or its own timeout between 2 and 15. Critical notifications and
 * ones that ask to stay show until dismissed. Do Not Disturb and an open clock panel hold back
 * every banner but critical ones.
 */
export const makeNotificationCenter = Effect.fnUntraced(function* () {
  const notifications = yield* Notifications;
  const doNotDisturb = yield* DoNotDisturb;
  const scope = yield* Scope.Scope;

  let listed: ReadonlyArray<ShellNotification> = [];
  let banner: ShellNotification | null = null;
  let waiting: ReadonlyArray<ShellNotification> = [];
  let unseen = false;
  let dnd = false;
  let openPanels = 0;
  let hovered = false;
  // The banner's timer, how long it has left when it started (null while it stays), and when.
  let timer: Fiber.Fiber<void> | null = null;
  let remainingMs: number | null = null;
  let timerStartedAt = 0;

  const state = yield* SubscriptionRef.make<NotificationCenterState>({
    notifications: listed,
    banner,
    unseen,
    doNotDisturb: dnd,
  });

  const publish = Effect.suspend(() =>
    SubscriptionRef.set(state, { notifications: listed, banner, unseen, doNotDisturb: dnd }),
  );

  const stopTimer = Effect.suspend(() => {
    const running = timer;
    timer = null;
    return running === null ? Effect.void : Fiber.interrupt(running);
  });

  const startTimer: Effect.Effect<void> = Effect.gen(function* () {
    yield* stopTimer;

    if (banner === null || hovered || remainingMs === null) {
      return;
    }

    const id = banner.id;
    timerStartedAt = yield* Clock.currentTimeMillis;
    timer = yield* Effect.sleep(remainingMs).pipe(
      Effect.andThen(
        Effect.uninterruptible(
          Effect.suspend(() => {
            // The timer is done, so hiding the banner doesn't interrupt it.
            timer = null;
            return hideBanner(id).pipe(Effect.andThen(publish));
          }),
        ),
      ),
      Effect.forkIn(scope),
    );
  });

  const showBanner = (notification: ShellNotification) =>
    Effect.suspend(() => {
      banner = notification;
      remainingMs = bannerDuration(notification);
      return startTimer;
    });

  /** Shows the next waiting banner, or none. */
  const advance = Effect.suspend(() => {
    const [next, ...rest] = waiting;
    waiting = rest;

    if (next !== undefined) {
      return showBanner(next);
    }

    banner = null;
    // The banner's window goes away, so the pointer can't stay over it.
    hovered = false;
    return stopTimer;
  });

  /** Hides the banner showing `id`, dropping a transient one for good. */
  const hideBanner = (id: number) =>
    Effect.gen(function* () {
      if (banner?.id !== id) {
        return;
      }

      if (banner.transient) {
        yield* notifications.close(id, "expired");
      }

      yield* advance;
    });

  /** Holds back every banner but critical ones, dropping transient ones for good. */
  const suppressBanners = Effect.gen(function* () {
    for (const notification of waiting) {
      if (notification.urgency !== "critical" && notification.transient) {
        yield* notifications.close(notification.id, "expired");
      }
    }

    waiting = waiting.filter((notification) => notification.urgency === "critical");

    if (banner !== null && banner.urgency !== "critical") {
      yield* hideBanner(banner.id);
    }
  });

  const queueBanner = (notification: ShellNotification) =>
    Effect.gen(function* () {
      if (banner === null) {
        return yield* showBanner(notification);
      }

      if (notification.urgency === "critical") {
        const after = waiting.findLastIndex((other) => other.urgency === "critical") + 1;
        waiting = [...waiting.slice(0, after), notification, ...waiting.slice(after)];
      } else {
        waiting = [...waiting, notification];
      }

      // A burst keeps its newest banners, and never drops critical ones.
      while (waiting.length > MAX_WAITING) {
        const oldest = waiting.find((other) => other.urgency !== "critical");

        if (oldest === undefined) {
          break;
        }

        waiting = waiting.filter((other) => other !== oldest);

        if (oldest.transient) {
          yield* notifications.close(oldest.id, "expired");
        }
      }
    });

  /** Takes a notification out of the list, banner and queue, returning whether it was there. */
  const remove = (id: number) =>
    Effect.gen(function* () {
      const found = findNotification(id) !== undefined;
      listed = listed.filter((notification) => notification.id !== id);
      waiting = waiting.filter((notification) => notification.id !== id);

      if (listed.length === 0) {
        unseen = false;
      }

      if (banner?.id === id) {
        yield* advance;
      }

      return found;
    });

  const findNotification = (id: number) =>
    banner?.id === id
      ? banner
      : (listed.find((notification) => notification.id === id) ??
        waiting.find((notification) => notification.id === id));

  const receive = (incoming: Notification) =>
    Effect.gen(function* () {
      const notification: ShellNotification = {
        ...incoming,
        receivedAt: yield* Clock.currentTimeMillis,
      };
      const { id } = notification;
      const isListed = listed.some((other) => other.id === id);

      // A replaced notification keeps its place in the list.
      if (notification.transient) {
        listed = listed.filter((other) => other.id !== id);
      } else if (isListed) {
        listed = listed.map((other) => (other.id === id ? notification : other));
      } else {
        listed = [notification, ...listed];
      }

      for (const dropped of listed.slice(MAX_LISTED)) {
        yield* remove(dropped.id);
        yield* notifications.close(dropped.id, "expired");
      }

      if (!notification.transient && openPanels === 0) {
        unseen = true;
      }

      const suppressed = notification.urgency !== "critical" && (dnd || openPanels > 0);

      if (banner?.id === id) {
        if (suppressed) {
          yield* hideBanner(id);
        } else {
          yield* showBanner(notification);
        }

        return;
      }

      waiting = waiting.filter((other) => other.id !== id);

      if (!suppressed) {
        return yield* queueBanner(notification);
      }

      if (notification.transient) {
        yield* notifications.close(id, "expired");
      }
    });

  yield* notifications.events.pipe(
    Stream.runForEach((event) =>
      (event.kind === "notified"
        ? receive(event.notification)
        : remove(event.id).pipe(Effect.asVoid)
      ).pipe(Effect.andThen(publish)),
    ),
    Effect.forkIn(scope),
  );

  yield* doNotDisturb.changes.pipe(
    Stream.runForEach((enabled) =>
      Effect.gen(function* () {
        dnd = enabled;

        if (enabled) {
          yield* suppressBanners;
        }

        yield* publish;
      }),
    ),
    Effect.forkIn(scope),
  );

  return {
    state,

    dismiss: (id) =>
      Effect.gen(function* () {
        if (yield* remove(id)) {
          yield* notifications.close(id, "dismissed");
          yield* publish;
        }
      }),

    clear: Effect.gen(function* () {
      const all = [...new Set([...listed, ...waiting, ...(banner === null ? [] : [banner])])];
      listed = [];
      waiting = [];
      unseen = false;
      yield* advance;

      for (const notification of all) {
        yield* notifications.close(notification.id, "dismissed");
      }

      yield* publish;
    }),

    invokeAction: (id, key) =>
      Effect.gen(function* () {
        const notification = findNotification(id);

        if (notification === undefined) {
          return;
        }

        yield* notifications.invokeAction(id, key);

        if (!notification.resident) {
          yield* remove(id);
          yield* notifications.close(id, "dismissed");
          yield* publish;
        }
      }),

    setPanelOpen: (open) =>
      Effect.gen(function* () {
        openPanels = Math.max(0, openPanels + (open ? 1 : -1));

        if (open) {
          unseen = false;
          yield* suppressBanners;
        }

        yield* publish;
      }),

    setBannerHovered: (isHovered) =>
      Effect.gen(function* () {
        // Ignore a late enter event when no banner is active, so the next banner's timer can't stall.
        if ((isHovered && banner === null) || isHovered === hovered) {
          return;
        }

        hovered = isHovered;

        if (!isHovered) {
          return yield* startTimer;
        }

        if (timer !== null && remainingMs !== null) {
          const elapsed = (yield* Clock.currentTimeMillis) - timerStartedAt;
          remainingMs = Math.max(0, remainingMs - elapsed);
        }

        yield* stopTimer;
      }),
  } satisfies NotificationCenter;
});

/**
 * How long a banner shows before it hides, in milliseconds, or null when it stays until
 * dismissed: critical notifications and ones with a timeout of 0. Otherwise the app's own
 * timeout, kept between 2 and 15 seconds, or 4 seconds by default.
 */
export function bannerDuration(notification: Notification): number | null {
  if (notification.urgency === "critical" || notification.expireTimeout === 0) {
    return null;
  }

  if (notification.expireTimeout < 0) {
    return DEFAULT_BANNER_MS;
  }

  return Math.min(MAX_BANNER_MS, Math.max(MIN_BANNER_MS, notification.expireTimeout));
}

// Lives while something reads `notificationState`, which the shell does through
// `shownNotifications` only while the notifications module is on, so turning the module off stops
// the daemon and gives up its bus name.
const notificationCenter = shellRuntime.atom(makeNotificationCenter());

/** The notification list, banner, unseen dot and Do Not Disturb, updated as they change. */
export const notificationState = shellRuntime.atom((get) =>
  Stream.unwrap(
    Effect.map(get.result(notificationCenter), (center) => SubscriptionRef.changes(center.state)),
  ),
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
  Effect.fn("dismissNotification")(function* (id: number, get: Atom.FnContext) {
    const center = yield* get.result(notificationCenter);
    yield* center.dismiss(id);
  }),
  { concurrent: true },
);

/** Dismisses every notification. */
export const clearNotifications = shellRuntime.fn(
  Effect.fn("clearNotifications")(function* (_: void, get: Atom.FnContext) {
    const center = yield* get.result(notificationCenter);
    yield* center.clear;
  }),
  { concurrent: true },
);

/** Invokes one of a notification's actions, or its `default` action for a click on it. */
export const invokeNotificationAction = shellRuntime.fn(
  Effect.fn("invokeNotificationAction")(function* (
    input: { readonly id: number; readonly key: string },
    get: Atom.FnContext,
  ) {
    const center = yield* get.result(notificationCenter);
    yield* center.invokeAction(input.id, input.key);
  }),
  { concurrent: true },
);

/** Tells the notifications a clock panel opened or closed. */
export const setNotificationsPanelOpen = shellRuntime.fn(
  Effect.fn("setNotificationsPanelOpen")(function* (open: boolean, get: Atom.FnContext) {
    const center = yield* get.result(notificationCenter);
    yield* center.setPanelOpen(open);
  }),
  { concurrent: true },
);

/** Tells the notifications whether the pointer is over the banner. */
export const setNotificationBannerHovered = shellRuntime.fn(
  Effect.fn("setNotificationBannerHovered")(function* (hovered: boolean, get: Atom.FnContext) {
    const center = yield* get.result(notificationCenter);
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
