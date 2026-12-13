import * as GLib from "@gtkx/gi/glib";
import { Effect, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Authenticator } from "../services/authenticator.ts";
import { Logind } from "../services/logind.ts";
import { SessionLock } from "../services/session-lock.ts";
import type { LockTrigger, SessionLockState } from "../services/session-lock.ts";
import { shellRuntime } from "./runtime.ts";
import { moduleEnabled } from "./settings.ts";

export type { LockMonitor } from "../services/session-lock.ts";

/** Inline authentication error shown on the lock screen unlock prompt. */
export const lockAuthError = Atom.make<string | null>(null);

/** True while PAM verification is running on the lock screen. */
export const lockAuthPending = Atom.make((get) => AsyncResult.isWaiting(get(checkLockPassword)));

/**
 * Whether the lock screen shows the shield or the unlock prompt. Shared by every monitor's lock
 * surface, so a key or click on whichever one has focus wakes them all.
 */
export const lockScreenMode = Atom.make<"shield" | "unlock">("shield");

/** The password typed so far, shared by every monitor's unlock prompt. */
export const lockPassword = Atom.make("");

/**
 * True once the password checks out, while the lock surfaces fade out. The session stays locked
 * until `finishUnlock` runs, once every monitor has faded or the fade's time limit has passed.
 */
export const lockUnlocking = Atom.make(false);

// Cancels any password check still running first, so it can't unlock or show an error later.
function resetLockPrompt(get: Atom.FnContext) {
  get.set(checkLockPassword, Atom.Reset);
  get.set(lockAuthError, null);
  get.set(lockUnlocking, false);
  get.set(lockScreenMode, "shield");
  get.set(lockPassword, "");
}

/** Current lock screen state (whether locked and which monitors need lock surfaces). */
export const sessionLockState = shellRuntime.atom((get) =>
  Stream.unwrap(
    SessionLock.useSync((service) =>
      service.changes.pipe(
        Stream.tap((state) =>
          Effect.sync(() => {
            // Reset once unlocked so the next lock (manual, logind, or idle) starts on the shield
            // without flashing the shield while the lock surface is still closing.
            if (state.phase === "unlocked") {
              resetLockPrompt(get);
            }
          }),
        ),
      ),
    ),
  ),
);

/**
 * Locks the session across all monitors, saying what asked for it, unless the lock screen module
 * is off.
 */
export const lockSession = shellRuntime.fn(
  Effect.fn("lockSession")(function* (trigger: LockTrigger, get: Atom.FnContext) {
    if (!get(moduleEnabled("lockScreen"))) {
      return yield* Effect.logDebug("Not locking, as the lock screen is off in the settings");
    }

    if (!isLocked(get(sessionLockState)) || get(lockAuthPending) || get(lockUnlocking)) {
      resetLockPrompt(get);
    }

    const sessionLock = yield* SessionLock;
    yield* sessionLock.lock(trigger);
  }),
);

/**
 * How long `PrepareForSleep` waits for the compositor to confirm the lock before releasing the
 * sleep delay inhibitor anyway. Kept under systemd-logind's default 5-second `InhibitDelayMaxSec`.
 */
const SLEEP_LOCK_TIMEOUT = "3 seconds";

/**
 * Watches systemd-logind Lock, Unlock, and PrepareForSleep signals while the shell runs. A
 * `LockedHint` already set at startup means the shell stopped while locked, so it locks again
 * straight away. `SessionLock` keeps the hint in step from then on.
 */
export const logindLockWatcher = shellRuntime.atom((get) =>
  Effect.gen(function* () {
    const logind = yield* Logind;
    const sessionLock = yield* SessionLock;

    const resetIfNeeded = () => {
      if (
        !isLocked(get.once(sessionLockState)) ||
        get.once(lockAuthPending) ||
        get.once(lockUnlocking)
      ) {
        resetLockPrompt(get);
      }
    };

    const lock = (trigger: LockTrigger) => {
      resetIfNeeded();
      return sessionLock.lock(trigger);
    };

    if (yield* logind.lockedHint) {
      yield* Effect.logWarning("Locking again, as the session was left locked");
      yield* lock("left locked");
    }

    yield* logind.lockEvents.pipe(
      Stream.runForEach((event) => {
        if (event === "lock") {
          return lock("logind");
        }

        if (typeof event === "object") {
          resetIfNeeded();
          return sessionLock
            .lockAndWait("logind")
            .pipe(
              Effect.timeoutOption(SLEEP_LOCK_TIMEOUT),
              Effect.asVoid,
              Effect.ensuring(event.release),
            );
        }

        get.set(checkLockPassword, Atom.Reset);
        get.set(lockAuthError, null);
        get.set(lockPassword, "");
        // Queued without waiting for it to finish, so a Lock right after can still cancel it.
        // Starting it immediately queues it before the next event, keeping logind's order.
        return Effect.forkChild(sessionLock.unlock, { startImmediately: true });
      }),
    );
  }),
);

/**
 * Checks the user's password via PAM and, on success, sets `lockUnlocking` before it finishes, so
 * the prompt stays busy through the fade-out until `finishUnlock` releases the lock. Writing
 * `Atom.Reset` cancels a running check and stops the PAM helper, as a new lock or an outside
 * unlock does. Kept alive, since otherwise the check would be dropped whenever no monitor shows the
 * prompt, like when one is unplugged mid-check; this way it runs until it finishes or is reset.
 * Private, since writing a password while a check runs would interrupt it: callers go through
 * `submitLockPassword`.
 */
const checkLockPassword = shellRuntime
  .fn(
    Effect.fn("checkLockPassword")(function* (password: string, get: Atom.FnContext) {
      get.set(lockAuthError, null);

      const authenticator = yield* Authenticator;
      const ok = yield* authenticator.authenticate(GLib.getUserName(), password);

      if (ok) {
        yield* Effect.logDebug("Password accepted, unlocking once the lock screen fades out");
        get.set(lockUnlocking, true);
      } else {
        get.set(lockAuthError, "Sorry, that didn't work. Please try again.");
      }
    }),
  )
  .pipe(Atom.keepAlive);

/**
 * Submits a password for checking, unless one is already being checked, the lock is fading out,
 * or it's empty. A repeat submit is ignored rather than restarting the check, which would
 * interrupt PAM mid-conversation.
 */
export const submitLockPassword = Atom.writable(
  (get) => get(checkLockPassword),
  (ctx, password: string) => {
    if (ctx.get(lockAuthPending) || ctx.get(lockUnlocking) || password.length === 0) {
      return;
    }

    ctx.set(checkLockPassword, password);
  },
);

/**
 * Releases the session lock after a right password, once the lock surfaces have faded out or the
 * fade's time limit has passed.
 */
export const finishUnlock = shellRuntime.fn(
  Effect.fn("finishUnlock")(function* (_: void, get: Atom.FnContext) {
    if (!get(lockUnlocking)) {
      return;
    }

    const sessionLock = yield* SessionLock;
    yield* sessionLock.unlock;
  }),
);

function isLocked(result: AsyncResult.AsyncResult<SessionLockState, unknown>): boolean {
  const state = AsyncResult.getOrElse(result, () => null);

  return state !== null && state.phase !== "unlocked";
}
