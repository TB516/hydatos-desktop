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

function resetLockPrompt(get: Atom.FnContext) {
  get.set(lockAuthError, null);
  get.set(lockAuthPending, false);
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

    if (!isLocked(get(sessionLockState))) {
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
          if (!isLocked(get.once(sessionLockState))) {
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

/** Verifies the user's password via PAM and unlocks the session on success. */
export const submitLockPassword = shellRuntime.fn(
  Effect.fn("submitLockPassword")(function* (password: string, get: Atom.FnContext) {
    if (get(lockAuthPending) || password.length === 0) {
      return;
    }

    get.set(lockAuthPending, true);
    get.set(lockAuthError, null);

    const authenticator = yield* Authenticator;
    const sessionLock = yield* SessionLock;
    const username = GLib.getUserName();
    const ok = yield* authenticator
      .authenticate(username, password)
      .pipe(Effect.ensuring(Effect.sync(() => get.set(lockAuthPending, false))));

    if (ok) {
      yield* sessionLock.unlock;
      return;
    }

    get.set(lockAuthError, "Sorry, that didn't work. Please try again.");
  }),
);

function isLocked(result: AsyncResult.AsyncResult<{ readonly locked: boolean }, unknown>): boolean {
  return AsyncResult.getOrElse(result, () => ({ locked: false })).locked;
}
