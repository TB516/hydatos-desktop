import { expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import { DoNotDisturb } from "./do-not-disturb.ts";
import { Notifications } from "./notifications.ts";
import type { Notification, NotificationEvent } from "./notifications.ts";
import { makeNotificationCenter, NotificationCenter } from "./center.ts";
import type { NotificationCenterState } from "./center.ts";

/**
 * Starts the notification center for the test's scope, with Do Not Disturb starting as `dnd`.
 *
 * Banners run on timeouts of seconds, so the test's `TestClock` drives them, which the D-Bus
 * side can't follow. That side has its own test against a private bus, so here a stand-in
 * daemon sends events on cue and records what the center tells apps, and Do Not Disturb is kept
 * in memory.
 */
const startCenter = Effect.fnUntraced(function* (options: { readonly dnd: boolean }) {
  const events = yield* Queue.unbounded<NotificationEvent>();
  const told: Array<string> = [];
  const dnd = yield* SubscriptionRef.make(options.dnd);

  const center = yield* makeNotificationCenter().pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(
          Notifications,
          Notifications.of({
            events: Stream.fromQueue(events),
            close: (id, reason) => Effect.sync(() => told.push(`closed ${id} ${reason}`)),
            invokeAction: (id, key) => Effect.sync(() => told.push(`action ${id} ${key}`)),
            send: () => Effect.void,
          }),
        ),
        Layer.succeed(
          DoNotDisturb,
          DoNotDisturb.of({
            changes: SubscriptionRef.changes(dnd),
            setEnabled: (enabled) => SubscriptionRef.set(dnd, enabled),
          }),
        ),
      ),
    ),
  );
  const nextState = yield* watchStates(SubscriptionRef.changes(center.state));
  yield* nextState((state) => state.doNotDisturb === options.dnd);

  return {
    center,
    nextState,
    /** What the center told apps, oldest first. */
    told,
    setDoNotDisturb: (enabled: boolean) => SubscriptionRef.set(dnd, enabled),
    /** Sends a notification from an app with `id` and the given fields. */
    send: (id: number, fields: Partial<Notification> = {}) =>
      Queue.offer(events, { kind: "notified", notification: notification(id, fields) }),
    /** The app closes notification `id`. */
    closeFromApp: (id: number) => Queue.offer(events, { kind: "closed", id }),
  };
});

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

const bannerId = (state: NotificationCenterState) => state.banner?.id ?? null;
const listedIds = (state: NotificationCenterState) =>
  state.notifications.map((notification) => notification.id);

it.effect(
  "shows one banner at a time, keeps the three newest waiting with critical ones first, and holds critical ones until dismissed",
  () =>
    Effect.gen(function* () {
      const { center, nextState, told, send } = yield* startCenter({ dnd: false });

      for (const id of [1, 2, 3, 4, 5]) {
        yield* send(id);
      }
      yield* send(6, { urgency: "critical" });
      const burst = yield* nextState((state) => state.notifications.length === 6);

      yield* TestClock.adjust("4 seconds");
      const critical = yield* nextState((state) => bannerId(state) !== 1);
      yield* TestClock.adjust("1 minute");
      const stillCritical = yield* SubscriptionRef.get(center.state);

      yield* center.dismiss(6);
      const afterDismiss = yield* SubscriptionRef.get(center.state);
      yield* TestClock.adjust("4 seconds");
      const last = yield* nextState((state) => bannerId(state) !== 4);
      yield* TestClock.adjust("4 seconds");
      const done = yield* nextState((state) => state.banner === null);

      expect(bannerId(burst)).toBe(1);
      expect(listedIds(burst)).toEqual([6, 5, 4, 3, 2, 1]);
      // 2 and 3 were bumped from the queue by newer ones, and the critical one went first.
      expect(bannerId(critical)).toBe(6);
      expect(bannerId(stillCritical)).toBe(6);
      expect(bannerId(afterDismiss)).toBe(4);
      expect(listedIds(afterDismiss)).toEqual([5, 4, 3, 2, 1]);
      expect(bannerId(last)).toBe(5);
      // Banners that time out stay in the list.
      expect(listedIds(done)).toEqual([5, 4, 3, 2, 1]);
      expect(told).toEqual(["closed 6 dismissed"]);
    }),
);

it.effect(
  "times banners by their own timeout within 2 to 15 seconds, pauses while hovered, and forgets transient ones",
  () =>
    Effect.gen(function* () {
      const { center, nextState, told, send } = yield* startCenter({ dnd: false });

      yield* send(1, { expireTimeout: 500 });
      yield* nextState((state) => bannerId(state) === 1);
      yield* TestClock.adjust("1999 millis");
      const shortBefore = bannerId(yield* SubscriptionRef.get(center.state));
      yield* TestClock.adjust("1 milli");
      yield* nextState((state) => state.banner === null);

      // A stale hover event while no banner is up must not stall the next banner's timer.
      yield* center.setBannerHovered(true);

      yield* send(2, { expireTimeout: 60_000 });
      yield* nextState((state) => bannerId(state) === 2);
      yield* TestClock.adjust("10 seconds");
      yield* center.setBannerHovered(true);
      yield* TestClock.adjust("1 minute");
      const hovered = bannerId(yield* SubscriptionRef.get(center.state));
      yield* center.setBannerHovered(false);
      yield* TestClock.adjust("4999 millis");
      const longBefore = bannerId(yield* SubscriptionRef.get(center.state));
      yield* TestClock.adjust("1 milli");
      yield* nextState((state) => state.banner === null);

      yield* send(3, { transient: true });
      const transient = yield* nextState((state) => bannerId(state) === 3);
      yield* TestClock.adjust("4 seconds");
      yield* nextState((state) => state.banner === null);

      yield* send(4, { expireTimeout: 0 });
      yield* nextState((state) => bannerId(state) === 4);
      yield* TestClock.adjust("1 hour");
      const staying = yield* SubscriptionRef.get(center.state);

      expect(shortBefore).toBe(1);
      expect(hovered).toBe(2);
      expect(longBefore).toBe(2);
      expect(listedIds(transient)).toEqual([2, 1]);
      expect(bannerId(staying)).toBe(4);
      expect(listedIds(staying)).toEqual([4, 2, 1]);
      expect(told).toEqual(["closed 3 expired"]);
    }),
);

it.effect(
  "holds back all but critical banners for Do Not Disturb and the clock panel, and tracks the unseen dot",
  () =>
    Effect.gen(function* () {
      const { center, nextState, told, send, setDoNotDisturb } = yield* startCenter({
        dnd: true,
      });

      yield* send(1, { transient: true });
      yield* send(2);
      const quiet = yield* nextState((state) => listedIds(state).includes(2));
      yield* send(3, { urgency: "critical" });
      const critical = yield* nextState((state) => bannerId(state) === 3);
      yield* center.dismiss(3);

      yield* setDoNotDisturb(false);
      yield* nextState((state) => !state.doNotDisturb);
      yield* center.setPanelOpen(true);
      const opened = yield* SubscriptionRef.get(center.state);
      yield* send(4);
      const whileOpen = yield* nextState((state) => listedIds(state).includes(4));
      yield* center.setPanelOpen(false);

      yield* send(5);
      const banner = yield* nextState((state) => bannerId(state) === 5);
      yield* setDoNotDisturb(true);
      const hushed = yield* nextState((state) => state.doNotDisturb);

      yield* center.clear;
      const cleared = yield* SubscriptionRef.get(center.state);

      expect(quiet.banner).toBeNull();
      expect(listedIds(quiet)).toEqual([2]);
      expect(quiet.unseen).toBe(true);
      expect(bannerId(critical)).toBe(3);
      expect(opened.unseen).toBe(false);
      expect(whileOpen.banner).toBeNull();
      expect(whileOpen.unseen).toBe(false);
      expect(banner.unseen).toBe(true);
      expect(hushed.banner).toBeNull();
      expect(cleared.notifications).toEqual([]);
      expect(cleared.unseen).toBe(false);
      expect(told).toEqual([
        "closed 1 expired",
        "closed 3 dismissed",
        "closed 5 dismissed",
        "closed 4 dismissed",
        "closed 2 dismissed",
      ]);
    }),
);

it.effect(
  "replaces notifications in place, and removes ones their apps close or whose actions run",
  () =>
    Effect.gen(function* () {
      const { center, nextState, told, send, closeFromApp } = yield* startCenter({ dnd: false });

      yield* send(1, { summary: "Downloading" });
      yield* send(2, { resident: true });
      yield* send(3);
      yield* nextState((state) => state.notifications.length === 3);
      yield* TestClock.adjust("12 seconds");
      yield* nextState((state) => state.banner === null);

      yield* send(1, { summary: "Downloaded" });
      const replaced = yield* nextState((state) => state.banner?.summary === "Downloaded");

      yield* center.invokeAction(1, "default");
      yield* center.invokeAction(2, "mute");
      const afterActions = yield* SubscriptionRef.get(center.state);

      yield* closeFromApp(2);
      const closed = yield* nextState((state) => !listedIds(state).includes(2));

      expect(listedIds(replaced)).toEqual([3, 2, 1]);
      expect(replaced.notifications[2]?.summary).toBe("Downloaded");
      expect(listedIds(afterActions)).toEqual([3, 2]);
      expect(afterActions.banner).toBeNull();
      expect(listedIds(closed)).toEqual([3]);
      expect(told).toEqual(["action 1 default", "closed 1 dismissed", "action 2 mute"]);
    }),
);

it.effect("runs the center, and with it the daemon, only while something follows its state", () =>
  Effect.gen(function* () {
    // The daemon serves while its events are followed, so this counts the followers.
    let following = 0;
    const events = Stream.unwrap(
      Effect.acquireRelease(
        Effect.sync(() => following++),
        () => Effect.sync(() => following--),
      ).pipe(Effect.as(Stream.never)),
    );
    const daemon = Layer.succeed(
      Notifications,
      Notifications.of({
        events,
        close: () => Effect.void,
        invokeAction: () => Effect.void,
        send: () => Effect.void,
      }),
    );
    const doNotDisturb = Layer.succeed(
      DoNotDisturb,
      DoNotDisturb.of({ changes: Stream.make(false), setEnabled: () => Effect.void }),
    );

    yield* Effect.gen(function* () {
      const center = yield* NotificationCenter;
      expect(following).toBe(0);

      const watching = yield* Scope.make();
      const nextState = yield* watchStates(center.state).pipe(Scope.provide(watching));
      yield* nextState(() => true);
      expect(following).toBe(1);

      yield* Scope.close(watching, Exit.void);
      expect(following).toBe(0);
    }).pipe(
      Effect.provide(
        NotificationCenter.layer.pipe(Layer.provide(Layer.merge(daemon, doNotDisturb))),
      ),
    );
  }).pipe(Effect.scoped),
);

it.effect(
  "serializes an expiring transient banner against a concurrent dismissal without skipping the next banner",
  () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<NotificationEvent>();
      const dnd = yield* SubscriptionRef.make(false);
      const closeStarted = yield* Deferred.make<void>();
      const releaseClose = yield* Deferred.make<void>();
      const closed: Array<string> = [];

      const center = yield* makeNotificationCenter().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              Notifications,
              Notifications.of({
                events: Stream.fromQueue(events),
                close: (id, reason) =>
                  Effect.gen(function* () {
                    closed.push(`${id}:${reason}`);
                    if (id === 1 && reason === "expired") {
                      yield* Deferred.succeed(closeStarted, undefined);
                      yield* Deferred.await(releaseClose);
                    }
                  }),
                invokeAction: () => Effect.void,
                send: () => Effect.void,
              }),
            ),
            Layer.succeed(
              DoNotDisturb,
              DoNotDisturb.of({
                changes: SubscriptionRef.changes(dnd),
                setEnabled: (enabled) => SubscriptionRef.set(dnd, enabled),
              }),
            ),
          ),
        ),
      );
      const nextState = yield* watchStates(SubscriptionRef.changes(center.state));

      yield* Queue.offer(events, {
        kind: "notified",
        notification: notification(1, { transient: true }),
      });
      yield* Queue.offer(events, { kind: "notified", notification: notification(2, {}) });
      yield* Queue.offer(events, { kind: "notified", notification: notification(3, {}) });
      yield* nextState((state) => state.notifications.length === 2 && bannerId(state) === 1);

      // Let banner 1's expiry timer start closing it, then hold it mid-close while a dismiss runs.
      yield* TestClock.adjust("4 seconds");
      yield* Deferred.await(closeStarted);

      const dismiss = yield* Effect.forkChild(center.dismiss(1), { startImmediately: true });
      yield* Effect.yieldNow;
      yield* Deferred.succeed(releaseClose, undefined);
      yield* Fiber.join(dismiss);

      const after = yield* nextState((state) => bannerId(state) !== 1);
      // Banner 2 must show next (not get skipped to 3), and notification 1 must close only once.
      expect(bannerId(after)).toBe(2);
      expect(closed).toEqual(["1:expired"]);
    }),
);
