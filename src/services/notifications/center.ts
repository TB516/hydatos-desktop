import {
  Clock,
  Context,
  Effect,
  FiberHandle,
  Layer,
  Option,
  RcRef,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { DoNotDisturb } from "./do-not-disturb.ts";
import { Notifications } from "./notifications.ts";
import type { Notification } from "./notifications.ts";

/** How many notifications the list keeps, dropping the oldest past it. */
const MAX_LISTED = 50;
/** How many banners wait behind the one showing. Critical ones always wait. */
const MAX_WAITING = 3;
const DEFAULT_BANNER_MS = 4000;
const MIN_BANNER_MS = 2000;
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
type CenterControls = {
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

/** A running notification center, as `makeNotificationCenter` starts it. */
export type RunningNotificationCenter = CenterControls & {
  readonly state: SubscriptionRef.SubscriptionRef<NotificationCenterState>;
};

/**
 * Follows the notifications apps send, for the current scope, and keeps the list and the
 * GNOME-style banner queue: one banner at a time, up to three waiting with critical ones ahead,
 * each hiding after 4 seconds or its own timeout between 2 and 15. Critical notifications and
 * ones that ask to stay show until dismissed. Do Not Disturb and an open clock panel hold back
 * every banner but critical ones. `NotificationCenter` runs it while something follows its state;
 * tests start it directly.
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
  // How long the banner has left when its timer started (null while it stays), and when.
  let remainingMs: number | null = null;
  let timerStartedAt = 0;
  // Incremented on every timer start/stop so a timer that fired just before hover or banner
  // replacement can't hide the banner once it acquires the lock.
  let timerGeneration = 0;
  // Serializes every event, timer expiry, and UI control so concurrent bursts never interleave
  // across async `notifications.close` / `invokeAction` / `FiberHandle` calls.
  const lock = yield* Semaphore.make(1);
  const serialized = <A>(effect: Effect.Effect<A>) => Semaphore.withPermit(lock)(effect);
  // The banner's timer. Starting another interrupts the one running.
  const timer = yield* FiberHandle.make<void>();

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
    timerGeneration++;
    return FiberHandle.clear(timer);
  });

  const startTimer: Effect.Effect<void> = Effect.gen(function* () {
    yield* stopTimer;

    if (banner === null || hovered || remainingMs === null) {
      return;
    }

    const generation = ++timerGeneration;
    const id = banner.id;
    timerStartedAt = yield* Clock.currentTimeMillis;
    yield* FiberHandle.run(
      timer,
      Effect.sleep(remainingMs).pipe(
        // Hiding the banner stops its timer, so it runs on a fiber of its own.
        Effect.andThen(
          Effect.forkIn(
            serialized(
              Effect.gen(function* () {
                if (timerGeneration !== generation) {
                  return;
                }

                yield* hideBanner(id);
                yield* publish;
              }),
            ),
            scope,
          ),
        ),
      ),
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
      serialized(
        (event.kind === "notified"
          ? receive(event.notification)
          : remove(event.id).pipe(Effect.asVoid)
        ).pipe(Effect.andThen(publish)),
      ),
    ),
    Effect.forkIn(scope),
  );

  yield* doNotDisturb.changes.pipe(
    Stream.runForEach((enabled) =>
      serialized(
        Effect.gen(function* () {
          dnd = enabled;

          if (enabled) {
            yield* suppressBanners;
          }

          yield* publish;
        }),
      ),
    ),
    Effect.forkIn(scope),
  );

  return {
    state,

    dismiss: (id) =>
      serialized(
        Effect.gen(function* () {
          if (yield* remove(id)) {
            yield* notifications.close(id, "dismissed");
            yield* publish;
          }
        }),
      ),

    clear: serialized(
      Effect.gen(function* () {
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
    ),

    invokeAction: (id, key) =>
      serialized(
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
      ),

    setPanelOpen: (open) =>
      serialized(
        Effect.gen(function* () {
          openPanels = Math.max(0, openPanels + (open ? 1 : -1));

          if (open) {
            unseen = false;
            yield* suppressBanners;
          }

          yield* publish;
        }),
      ),

    setBannerHovered: (isHovered) =>
      serialized(
        Effect.gen(function* () {
          // Ignore a late enter event when no banner is active, so the next banner's timer can't stall.
          if ((isHovered && banner === null) || isHovered === hovered) {
            return;
          }

          hovered = isHovered;

          if (!isHovered) {
            return yield* startTimer;
          }

          if (Option.isSome(FiberHandle.getUnsafe(timer)) && remainingMs !== null) {
            const elapsed = (yield* Clock.currentTimeMillis) - timerStartedAt;
            remainingMs = Math.max(0, remainingMs - elapsed);
          }

          yield* stopTimer;
        }),
      ),
  } satisfies RunningNotificationCenter;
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

/**
 * The notification list and the GNOME-style banner queue, from `makeNotificationCenter`. It runs
 * while something follows `state`, and with it the notification daemon, so the shell only holds
 * the bus name while it shows notifications. The controls act on the running center.
 */
export class NotificationCenter extends Context.Service<
  NotificationCenter,
  CenterControls & {
    /** The list, banner, unseen dot and Do Not Disturb now, then after every change. */
    readonly state: Stream.Stream<NotificationCenterState>;
  }
>()("hydatos-shell/NotificationCenter") {
  static readonly layer = Layer.effect(
    NotificationCenter,
    Effect.gen(function* () {
      const running = yield* RcRef.make({ acquire: makeNotificationCenter() });
      const withCenter = <A>(use: (center: RunningNotificationCenter) => Effect.Effect<A>) =>
        RcRef.get(running).pipe(Effect.flatMap(use), Effect.scoped);

      return NotificationCenter.of({
        state: Stream.unwrap(
          RcRef.get(running).pipe(Effect.map((center) => SubscriptionRef.changes(center.state))),
        ),
        dismiss: (id) => withCenter((center) => center.dismiss(id)),
        clear: withCenter((center) => center.clear),
        invokeAction: (id, key) => withCenter((center) => center.invokeAction(id, key)),
        setPanelOpen: (open) => withCenter((center) => center.setPanelOpen(open)),
        setBannerHovered: (hovered) => withCenter((center) => center.setBannerHovered(hovered)),
      });
    }),
  );
}
