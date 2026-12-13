import type * as Gdk from "@gtkx/gi/gdk";
import * as GObject from "@gtkx/gi/gobject";
import type * as Gtk from "@gtkx/gi/gtk";
import { Context, Deferred, Effect, Fiber, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { connectScoped } from "./gobject.ts";
import { Logind } from "./logind.ts";

/**
 * Where the session lock is: `locking` from asking the compositor until it confirms, then
 * `locked` until it's released.
 */
export type SessionLockPhase = "unlocked" | "locking" | "locked";

/**
 * A monitor's lock surface: a bare window the session lock made for it and already handed to the
 * compositor, which the lock screen fills with its content. It lasts as long as the monitor does
 * in this lock, and the ID, unlike the monitor's connector name, never changes.
 */
export type LockMonitor = {
  readonly id: number;
  readonly monitor: Gdk.Monitor;
  readonly window: Gtk.Window;
};

/** The session lock and its lock surfaces, one for each monitor. */
export type SessionLockState = {
  readonly phase: SessionLockPhase;
  readonly monitors: ReadonlyArray<LockMonitor>;
};

/**
 * The CSS class on every lock surface, which the lock screen styles dark, so a surface the lock
 * screen hasn't filled yet shows dark rather than the compositor's own fallback color.
 */
export const lockWindowClass = "hydatos-lock-window";

/**
 * What asked for a lock, for the journal: going idle, logind (its `Lock` or `PrepareForSleep`
 * signal), starting up with logind's `LockedHint` still set, the `lock` action (from a keyboard
 * shortcut or `hydatos-shell lock`), or Quick Settings' Lock button.
 */
export type LockTrigger = "idle" | "logind" | "left locked" | "shortcut or CLI" | "quick settings";

const unlockedState: SessionLockState = { phase: "unlocked", monitors: [] };

/**
 * How long each `LockedHint` call waits for logind, so a logind that doesn't answer can't hold up
 * unlocking for long.
 */
const LOCKED_HINT_TIMEOUT = "1 second";

/**
 * What the controller handles, in arrival order: a lock or unlock request, or the compositor
 * ending the lock of `instance` itself. `request` numbers each unlock among all requests, so a
 * lock requested after it can cancel it.
 */
type Message =
  | {
      readonly kind: "lock";
      readonly trigger: LockTrigger;
      readonly settled?: Deferred.Deferred<void>;
    }
  | { readonly kind: "unlock"; readonly request: number; readonly done: Deferred.Deferred<void> }
  | { readonly kind: "ended"; readonly instance: object };

type MonitorEvent = { readonly kind: "added" | "removed"; readonly entry: LockMonitor };

/**
 * Controls the Wayland `ext-session-lock-v1` session lock via `gtk4-session-lock`, and is the only
 * thing that talks to it. One fiber handles lock and unlock requests one at a time, in the order
 * they arrive. Each lock runs on a fresh library instance, so nothing one lock leaves behind (like
 * a refusal) can affect the next, and makes each monitor's lock surface itself, the moment the
 * library reports the monitor. A lock cancels any unlock requested before it, so the session
 * never briefly unlocks between them. It also keeps logind's `LockedHint` in step: set alongside
 * asking the compositor to lock, and cleared once fully unlocked or refused.
 */
export class SessionLock extends Context.Service<
  SessionLock,
  {
    /** Stream of lock state changes and the lock surfaces to fill. */
    readonly changes: Stream.Stream<SessionLockState>;
    /**
     * Asks to lock the session across all monitors, saying what asked for it. Does nothing more
     * while already locked.
     */
    readonly lock: (trigger: LockTrigger) => Effect.Effect<void>;
    /**
     * Locks the session and waits until the compositor confirms (or refuses) it, or returns
     * straight away when already locked or unsupported. Used before releasing a suspend delay lock.
     */
    readonly lockAndWait: (trigger: LockTrigger) => Effect.Effect<void>;
    /**
     * Asks to release the session lock once authentication succeeds, returning once it's handled:
     * unlocked, or nothing to unlock. After a lock still waiting on the compositor, it waits for
     * that first, and does nothing if the lock is refused. A lock requested after it cancels it.
     */
    readonly unlock: Effect.Effect<void>;
  }
>()("hydatos-shell/SessionLock") {
  static readonly layer = Layer.effect(
    SessionLock,
    Effect.gen(function* () {
      const logind = yield* Logind;
      const stateRef = yield* SubscriptionRef.make<SessionLockState>(unlockedState);
      const messages = yield* Queue.unbounded<Message>();
      let nextMonitorId = 0;
      // Numbers every lock and unlock request in the order they're made.
      let requestCount = 0;
      let lastLockRequest = 0;

      // Lazy-load GTK and `gtk4-session-lock` on first lock so importing or building the shell
      // runtime in headless logic tests never loads GTK or tries to open a Wayland display.
      const loadLibraries = yield* Effect.cached(
        Effect.promise(() =>
          Promise.all([import("@gtkx/gi/gtk"), import("@gtkx/gi/gtk4sessionlock")]),
        ),
      );

      const setLockedHint = (locked: boolean) =>
        logind
          .setLockedHint(locked)
          .pipe(
            Effect.timeout(LOCKED_HINT_TIMEOUT),
            Effect.ignore({ log: "Warn", message: "Setting logind's LockedHint failed" }),
          );

      const followMonitor = (event: MonitorEvent) => {
        const { id, monitor } = event.entry;
        const details = { id, connector: monitor.getConnector() };

        if (event.kind === "removed") {
          return Effect.logDebug("Lock surface removed", details).pipe(
            Effect.andThen(
              SubscriptionRef.update(stateRef, (state) => ({
                ...state,
                monitors: state.monitors.filter((entry) => entry !== event.entry),
              })),
            ),
          );
        }

        return Effect.logDebug("Lock surface added", details).pipe(
          Effect.andThen(
            SubscriptionRef.update(stateRef, (state) => ({
              ...state,
              monitors: [...state.monitors, event.entry],
            })),
          ),
        );
      };

      // One lock, from asking the compositor until it's over, handling the messages that arrive
      // meanwhile. Returns the unlock request that ended it, if one did, and the fiber setting
      // `LockedHint`, which the caller awaits before clearing it again. Closing its scope only
      // disconnects the handlers and never calls `unlock()`, so a shell that stops while locked
      // leaves the session locked.
      const runLock = Effect.fnUntraced(function* (settled: Deferred.Deferred<void> | undefined) {
        const settle = () =>
          settled === undefined ? Effect.void : Deferred.succeed(settled, undefined);
        const [Gtk, gtkSessionLock] = yield* loadLibraries;

        yield* SubscriptionRef.set(stateRef, { phase: "locking", monitors: [] });

        const instance = gtkSessionLock.Instance.new();
        // True once locked, false if refused.
        const confirmed = Deferred.makeUnsafe<boolean>();
        const unlocked = Deferred.makeUnsafe<void>();
        let isUnlocked = false;
        const monitorEvents = yield* Queue.unbounded<MonitorEvent>();
        // A connected handler holds its closure, and so the lock surface, as long as its monitor
        // lives, so each is disconnected as soon as its monitor goes, and the rest once the lock ends.
        const invalidateHandlers = new Map<Gdk.Monitor, bigint>();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const [monitor, handlerId] of invalidateHandlers) {
              GObject.signalHandlerDisconnect(monitor, handlerId);
            }
          }),
        );
        yield* connectScoped(instance, () =>
          instance.connect("locked", () => Deferred.doneUnsafe(confirmed, Effect.succeed(true))),
        );
        yield* connectScoped(instance, () =>
          instance.connect("failed", () => Deferred.doneUnsafe(confirmed, Effect.succeed(false))),
        );
        yield* connectScoped(instance, () =>
          instance.connect("unlocked", () => {
            isUnlocked = true;
            Deferred.doneUnsafe(unlocked, Effect.void);
            Queue.offerUnsafe(messages, { kind: "ended", instance });
          }),
        );
        // Makes and assigns the monitor's surface right here, while the library is reporting the
        // monitor, so nothing can come between them. The library itself destroys the window once
        // the monitor goes or the lock ends.
        yield* connectScoped(instance, () =>
          instance.connect("monitor", (monitor) => {
            const window = new Gtk.Window();
            window.addCssClass(lockWindowClass);
            instance.assignWindowToMonitor(window, monitor);

            const entry: LockMonitor = { id: nextMonitorId++, monitor, window };
            const handlerId = monitor.connect("invalidate", () => {
              GObject.signalHandlerDisconnect(monitor, handlerId);
              invalidateHandlers.delete(monitor);
              Queue.offerUnsafe(monitorEvents, { kind: "removed", entry });
            });
            invalidateHandlers.set(monitor, handlerId);
            Queue.offerUnsafe(monitorEvents, { kind: "added", entry });
          }),
        );
        yield* Stream.fromQueue(monitorEvents).pipe(
          Stream.runForEach(followMonitor),
          Effect.forkScoped,
        );

        // Sets the hint alongside the lock rather than before it, so a slow logind can't hold it
        // up. Both are uninterruptible, so once the compositor is asked to lock, the shell stopping
        // waits for logind to hear it too (at most the hint's timeout). A restarted shell relocks
        // from the hint, so losing it would leave the compositor locked with nothing to unlock it.
        const [requested, hinted] = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const requested = instance.lock();
            const hinted = yield* Effect.forkChild(setLockedHint(true), { uninterruptible: true });
            return [requested, hinted] as const;
          }),
        );

        if (!requested || !(yield* Deferred.await(confirmed))) {
          yield* Effect.logWarning("The compositor refused the session lock");
          yield* settle();
          return { hinted, done: null };
        }

        yield* Effect.logDebug("The compositor locked the session");
        yield* SubscriptionRef.update(stateRef, (state): SessionLockState => ({
          ...state,
          phase: "locked",
        }));
        yield* settle();

        while (true) {
          const message = yield* Queue.take(messages);

          if (message.kind === "lock") {
            yield* Effect.logDebug("Ignoring a lock while already locked", {
              trigger: message.trigger,
            });
            if (message.settled !== undefined) {
              yield* Deferred.succeed(message.settled, undefined);
            }
            continue;
          }

          if (message.kind === "ended") {
            // Left over from an earlier lock's instance.
            if (message.instance !== instance) {
              continue;
            }

            // The session is now unlocked without a password, so this has to show in the journal.
            yield* Effect.logWarning("The compositor ended the session lock without a password");
            return { hinted, done: null };
          }

          // Cancelled by a later lock, so the session stays locked.
          if (message.request < lastLockRequest) {
            yield* Deferred.succeed(message.done, undefined);
            continue;
          }

          // If the compositor already ended this lock while the unlock request was queued, skip
          // calling `instance.unlock()` a second time.
          if (isUnlocked) {
            yield* Effect.logWarning("The compositor ended the session lock without a password");
            return { hinted, done: message.done };
          }

          instance.unlock();
          yield* Deferred.await(unlocked);
          yield* Effect.logInfo("Session unlocked");
          return { hinted, done: message.done };
        }
      }, Effect.scoped);

      const handle = Effect.fnUntraced(function* (message: Message) {
        // Nothing to unlock.
        if (message.kind === "unlock") {
          yield* Deferred.succeed(message.done, undefined);
          return;
        }

        // The compositor ending a lock that's already over.
        if (message.kind === "ended") {
          return;
        }

        const [, gtkSessionLock] = yield* loadLibraries;

        if (!gtkSessionLock.isSupported()) {
          if (message.settled !== undefined) {
            yield* Deferred.succeed(message.settled, undefined);
          }
          return yield* Effect.logWarning("Session lock is not supported by this compositor");
        }

        yield* Effect.logInfo("Locking the session", { trigger: message.trigger });
        const { hinted, done } = yield* runLock(message.settled);
        // Not reached when interrupted, as the shell stopping isn't an unlock.
        yield* Fiber.join(hinted);
        yield* setLockedHint(false);
        yield* SubscriptionRef.set(stateRef, unlockedState);

        if (done !== null) {
          yield* Deferred.succeed(done, undefined);
        }
      });

      yield* Queue.take(messages).pipe(Effect.flatMap(handle), Effect.forever, Effect.forkScoped);

      // Numbering a request and queueing it happen in one step, so no other request can land
      // between them and arrive out of order.
      const lock = (trigger: LockTrigger) =>
        Effect.sync(() => {
          lastLockRequest = ++requestCount;
          Queue.offerUnsafe(messages, { kind: "lock", trigger });
        });

      const lockAndWait = Effect.fn("SessionLock.lockAndWait")(function* (trigger: LockTrigger) {
        const settled = yield* Deferred.make<void>();
        yield* Effect.sync(() => {
          lastLockRequest = ++requestCount;
          Queue.offerUnsafe(messages, { kind: "lock", trigger, settled });
        });
        yield* Deferred.await(settled);
      });

      const unlock = Effect.gen(function* () {
        yield* Effect.logDebug("Session unlock requested");
        const done = yield* Deferred.make<void>();
        yield* Effect.sync(() =>
          Queue.offerUnsafe(messages, { kind: "unlock", request: ++requestCount, done }),
        );
        yield* Deferred.await(done);
      });

      return SessionLock.of({
        changes: SubscriptionRef.changes(stateRef),
        lock,
        lockAndWait,
        unlock,
      });
    }),
  );
}
