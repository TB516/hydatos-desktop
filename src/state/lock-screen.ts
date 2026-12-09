import type * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import type * as Gtk from "@gtkx/gi/gtk";
import { Effect, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Authenticator } from "../services/authenticator.ts";
import { Logind } from "../services/logind.ts";
import { SessionLock } from "../services/session-lock.ts";
import { shellRuntime } from "./runtime.ts";
import { moduleEnabled } from "./settings.ts";

/** Inline authentication error shown on the lock screen unlock prompt. */
export const lockAuthError = Atom.make<string | null>(null);

/** True while PAM verification is running on the lock screen. */
export const lockAuthPending = Atom.make(false);

/**
 * Whether the lock screen shows the shield or the unlock prompt. Shared by every monitor's lock
 * surface, so a key or click on whichever one has focus wakes them all.
 */
export const lockScreenMode = Atom.make<"shield" | "unlock">("shield");

/** The password typed so far, shared by every monitor's unlock prompt. */
export const lockPassword = Atom.make("");

/**
 * True once the password checks out, while the lock surfaces fade out. The session stays locked
 * until `finishUnlock` runs, once every monitor has faded.
 */
export const lockUnlocking = Atom.make(false);

function resetLockPrompt(get: Atom.FnContext) {
  get.set(lockAuthError, null);
  get.set(lockAuthPending, false);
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
            if (!state.locked) {
              resetLockPrompt(get);
            }
          }),
        ),
      ),
    ),
  ),
);

/** Locks the session across all monitors, unless the lock screen module is off. */
export const lockSession = shellRuntime.fn(
  Effect.fn("lockSession")(function* (_: void, get: Atom.FnContext) {
    if (!get(moduleEnabled("lockScreen"))) {
      return yield* Effect.logInfo("Not locking, as the lock screen is off in the settings");
    }

    if (!isLocked(get(sessionLockState)) || get(lockUnlocking)) {
      resetLockPrompt(get);
    }

    const sessionLock = yield* SessionLock;
    yield* sessionLock.lock;
  }),
);

/** Watches systemd-logind Lock, Unlock, and PrepareForSleep signals while the shell runs. */
export const logindLockWatcher = shellRuntime.atom((get) =>
  Effect.gen(function* () {
    const logind = yield* Logind;
    const sessionLock = yield* SessionLock;

    yield* logind.lockEvents.pipe(
      Stream.runForEach((event) => {
        if (event === "lock") {
          if (!isLocked(get.once(sessionLockState)) || get.once(lockUnlocking)) {
            resetLockPrompt(get);
          }

          return sessionLock.lock;
        }

        get.set(lockAuthError, null);
        get.set(lockAuthPending, false);
        get.set(lockPassword, "");
        return sessionLock.unlock;
      }),
    );
  }),
);

/** Binds an unrealized GTK window to a monitor on the active session lock. */
export const assignLockWindow = shellRuntime.fn(
  Effect.fn("assignLockWindow")(function* (input: {
    readonly window: Gtk.Window;
    readonly monitor: Gdk.Monitor;
  }) {
    const sessionLock = yield* SessionLock;
    yield* sessionLock.assignWindow(input.window, input.monitor);
  }),
);

/**
 * Verifies the user's password via PAM and, on success, sets `lockUnlocking` so the lock surfaces
 * fade out before `finishUnlock` releases the lock.
 */
export const submitLockPassword = shellRuntime.fn(
  Effect.fn("submitLockPassword")(function* (password: string, get: Atom.FnContext) {
    if (get(lockAuthPending) || get(lockUnlocking) || password.length === 0) {
      return;
    }

    get.set(lockAuthPending, true);
    get.set(lockAuthError, null);

    const authenticator = yield* Authenticator;
    const username = GLib.getUserName();
    const ok = yield* authenticator.authenticate(username, password).pipe(
      // Set before clearing `lockAuthPending`, so the entry stays dimmed through the fade-out.
      Effect.tap((ok) =>
        Effect.sync(() => {
          if (ok) {
            get.set(lockUnlocking, true);
          }
        }),
      ),
      Effect.ensuring(Effect.sync(() => get.set(lockAuthPending, false))),
    );

    if (!ok) {
      get.set(lockAuthError, "Sorry, that didn't work. Please try again.");
    }
  }),
);

/** Releases the session lock once the lock surfaces have faded out after a right password. */
export const finishUnlock = shellRuntime.fn(
  Effect.fn("finishUnlock")(function* (_: void, get: Atom.FnContext) {
    if (!get(lockUnlocking)) {
      return;
    }

    const sessionLock = yield* SessionLock;
    yield* sessionLock.unlock;
  }),
);

function isLocked(result: AsyncResult.AsyncResult<{ readonly locked: boolean }, unknown>): boolean {
  return AsyncResult.getOrElse(result, () => ({ locked: false })).locked;
}
