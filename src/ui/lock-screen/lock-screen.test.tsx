import { RegistryContext, RegistryProvider } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { act, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Deferred, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReactNode } from "react";
import { useContext } from "react";
import { assert, expect, onTestFinished, test, vi } from "vitest";
import { defaultSettingsLayer } from "../../../tests/fixtures/settings.ts";
import { addMonitor, firstMonitor, swaymsg } from "../../../tests/fixtures/sway.ts";
import { Authenticator } from "../../services/authenticator.ts";
import { Logind } from "../../services/logind.ts";
import { SessionLock } from "../../services/session-lock.ts";
import type { SessionLockState } from "../../services/session-lock.ts";
import { Settings } from "../../services/settings/settings.ts";
import { submitLockPassword } from "../../state/lock-screen.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { lockStyles } from "../components/lock-surface.tsx";
import { LockScreenContent } from "./lock-screen-content.tsx";
import { LockScreen } from "./lock-screen.tsx";

const shieldHint = "Press any key or click to unlock";

// Authenticator is a stand-in because real PAM needs a real account's password, which the test
// sandbox doesn't have; its own test covers running the PAM helper. SessionLock is a stand-in so
// the test can see the unlock without locking the worker's compositor; its `assignWindow` shows
// the window the way gtk4-session-lock does. Logind is a stand-in because logind can't run
// privately.
async function renderLockScreen(
  children: ReactNode,
  options: {
    authenticate: Authenticator["Service"]["authenticate"];
    unlock?: Effect.Effect<void>;
    changes?: SessionLock["Service"]["changes"];
    lockEvents?: Logind["Service"]["lockEvents"];
    monitors?: ReadonlyArray<Gdk.Monitor>;
    settings?: Layer.Layer<Settings>;
    areAnimationsEnabled?: boolean;
  },
) {
  const authLayer = Layer.succeed(
    Authenticator,
    Authenticator.of({ authenticate: options.authenticate }),
  );
  const lockLayer = Layer.succeed(
    SessionLock,
    SessionLock.of({
      changes: options.changes ?? Stream.make({ locked: true, monitors: options.monitors ?? [] }),
      lock: Effect.void,
      unlock: options.unlock ?? Effect.void,
      assignWindow: (window) => Effect.sync(() => window.present()),
    }),
  );
  const logindLayer = Layer.succeed(
    Logind,
    Logind.of({
      session: Effect.succeed(null),
      lockEvents: options.lockEvents ?? Stream.empty,
      sleepInhibited: Stream.make(false),
      setBrightness: () => Effect.void,
      suspend: Effect.void,
      reboot: Effect.void,
      powerOff: Effect.void,
      logout: Effect.void,
    }),
  );

  await render(
    <RegistryProvider
      initialValues={[
        [
          shellRuntime.layer,
          Layer.mergeAll(
            authLayer,
            lockLayer,
            logindLayer,
            options.settings ?? defaultSettingsLayer,
          ),
        ],
      ]}
    >
      {children}
    </RegistryProvider>,
    { areAnimationsEnabled: options.areAnimationsEnabled ?? false },
  );
}

test("opens on the shield, reveals unlock on click, shows error on wrong password, and unlocks on right password", async () => {
  const unlock = vi.fn(() => Effect.void);
  const authenticate = vi.fn((_user: string, password: string) =>
    Effect.succeed(password === "correct-horse"),
  );

  // The whole lock screen, since it releases the lock once its surfaces have faded out.
  await renderLockScreen(<LockScreen />, {
    authenticate,
    unlock: Effect.suspend(unlock),
    monitors: [firstMonitor()],
  });

  const hint = await screen.findByText(shieldHint);
  expect(hint).toBeVisible();

  await userEvent.click(hint);

  const entry = await screen.findByPlaceholderText("Password");
  await userEvent.type(entry, "wrong{Enter}");

  expect(await screen.findByText("Sorry, that didn't work. Please try again.")).toBeVisible();
  expect(unlock).not.toHaveBeenCalled();

  await userEvent.type(entry, "correct-horse{Enter}");

  expect(authenticate).toHaveBeenCalledTimes(2);
  // With animations off, the lock is released without waiting on a fade-out.
  await waitFor(() => expect(unlock).toHaveBeenCalledOnce());
});

test("gives the password entry the keyboard back after a wrong password", async () => {
  // Slow enough that the entry is insensitive, and loses focus, while PAM checks.
  await renderLockScreen(<LockScreenContent />, {
    authenticate: () => Effect.sleep("50 millis").pipe(Effect.as(false)),
  });
  await userEvent.click(await screen.findByText(shieldHint));

  const entry = await screen.findByPlaceholderText("Password");
  await userEvent.type(entry, "wrong{Enter}");

  expect(await screen.findByText("Sorry, that didn't work. Please try again.")).toBeVisible();
  await waitFor(() => expect(entry).toHaveFocus());
});

test("wakes on the first key without a click, leaving the password empty, and again after Escape", async () => {
  await renderLockScreen(<LockScreenContent />, { authenticate: () => Effect.succeed(false) });
  await screen.findByText(shieldHint);

  // No target: the keys go to whatever has focus, as they do from the compositor.
  await userEvent.keyboard("h");

  const entry = await screen.findByPlaceholderText("Password");
  expect(entry).toHaveFocus();
  expect(entry).toHaveValue("");

  await userEvent.keyboard("{Escape}");
  await screen.findByText(shieldHint);

  await userEvent.keyboard("{Enter}");

  expect(await screen.findByPlaceholderText("Password")).toHaveValue("");
});

test("a shortcut, a bare modifier or Escape leaves the shield up, and an arrow key wakes it", async () => {
  await renderLockScreen(<LockScreenContent />, { authenticate: () => Effect.succeed(false) });
  await screen.findByText(shieldHint);

  await userEvent.keyboard("{Control>}c{/Control}");
  await userEvent.keyboard("{Shift>}{/Shift}");
  await userEvent.keyboard("{Escape}");

  expect(screen.getByText(shieldHint)).toBeVisible();
  expect(screen.queryByPlaceholderText("Password")).toBeNull();

  // Proves the shield actually had keyboard focus while ignoring the keys above.
  await userEvent.keyboard("{ArrowRight}");
  expect(await screen.findByPlaceholderText("Password")).toHaveValue("");
});

/** The lock windows on screen, one per monitor. */
function lockWindows(): Array<Gtk.Window> {
  const toplevels = Gtk.Window.getToplevels();
  const windows: Array<Gtk.Window> = [];

  for (let index = 0; index < toplevels.getNItems(); index++) {
    const window = toplevels.getItem(index);

    if (window instanceof Gtk.Window && window.hasCssClass(lockStyles.window)) {
      windows.push(window);
    }
  }

  return windows;
}

/** The opacity of the contents of `window`, which fade in and out rather than the window. */
function contentOpacity(window: Gtk.Window): number {
  return window.getChild()?.getOpacity() ?? Number.NaN;
}

test("fades each monitor in when locking, and out before releasing the lock with animations on", async () => {
  const unlock = vi.fn(() => Effect.void);
  const monitors = [firstMonitor(), await addMonitor()];
  const state = Effect.runSync(
    SubscriptionRef.make<SessionLockState>({ locked: false, monitors: [] }),
  );

  await renderLockScreen(<LockScreen />, {
    authenticate: (_user, password) => Effect.succeed(password === "ok"),
    changes: SubscriptionRef.changes(state),
    unlock: Effect.suspend(unlock),
    areAnimationsEnabled: true,
  });

  // Locks once the test harness has settled, so the fade-in is still running when checked.
  await act(() => {
    Effect.runSync(SubscriptionRef.set(state, { locked: true, monitors }));
  });

  await waitFor(() => expect(lockWindows()).toHaveLength(monitors.length));
  const windows = lockWindows();
  // Clear from the first frame, never flashing at full strength.
  expect(windows.every((window) => contentOpacity(window) < 1)).toBe(true);
  await waitFor(() => expect(windows.map(contentOpacity)).toEqual([1, 1]));

  await userEvent.click(await screen.findByText(shieldHint));
  const entry = await screen.findByPlaceholderText("Password");
  await userEvent.type(entry, "ok{Enter}");

  // Still locked while fading out, with the prompt left in place, dimmed.
  expect(entry).toBeDisabled();
  expect(unlock).not.toHaveBeenCalled();
  await waitFor(() => expect(unlock).toHaveBeenCalledOnce());
  expect(windows.map(contentOpacity)).toEqual([0, 0]);
});

/** Gives the keyboard to `window`, as the compositor does when the user moves to its monitor. */
async function focusWindow(window: Gtk.Window, title: string) {
  window.setTitle(title);
  await waitFor(() => swaymsg(`[title="${title}"]`, "focus"));
  await waitFor(() => expect(window.isActive()).toBe(true));
}

test("shows the prompt only on the active monitor, which follows the keyboard, keeping what was typed", async () => {
  const authenticate = vi.fn(() => Effect.succeed(false));
  const monitors = [firstMonitor(), await addMonitor()];

  await renderLockScreen(<LockScreen />, { authenticate, monitors });

  await waitFor(() => expect(lockWindows()).toHaveLength(monitors.length));
  const [firstWindow, secondWindow] = lockWindows();
  assert(firstWindow && secondWindow);
  await focusWindow(firstWindow, "first-lock");

  // Only the active monitor shows the shield. The other shows just the backdrop.
  const [hint, ...otherHints] = await screen.findAllByText(shieldHint);
  assert(hint);
  expect(otherHints).toHaveLength(0);
  expect(hint.getRoot()).toBe(firstWindow);

  await userEvent.click(hint);
  await userEvent.type(await screen.findByPlaceholderText("Password"), "pw");

  // The compositor gives the keyboard to the second monitor's surface, and the prompt follows it
  // with the password typed so far.
  await focusWindow(secondWindow, "second-lock");

  await waitFor(() => {
    const entries = screen.getAllByPlaceholderText("Password");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.getRoot()).toBe(secondWindow);
  });
  const entry = screen.getByPlaceholderText("Password");
  expect(entry).toHaveValue("pw");
  expect(entry).toHaveFocus();

  await userEvent.keyboard(entry, "{Enter}");

  expect(authenticate).toHaveBeenCalledWith(expect.any(String), "pw");
});

test("shows the lock screen's wallpaper behind the shield, and none once set to null", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hydatos-lock-wallpaper-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const image = join(folder, "lock.png");
  const settingsPath = join(folder, "settings.jsonc");
  const pixels = Gdk.MemoryTexture.new(
    3,
    2,
    Gdk.MemoryFormat.R8G8B8A8,
    new GLib.Bytes(new Uint8Array(3 * 2 * 4).fill(0xff)),
    3 * 4,
  );
  assert(pixels.saveToPng(image));
  writeFileSync(settingsPath, JSON.stringify({ wallpaper: { lockScreen: { path: image } } }));

  await renderLockScreen(<LockScreen />, {
    authenticate: () => Effect.succeed(false),
    monitors: [firstMonitor()],
    settings: Settings.layerAt({ userPath: settingsPath, systemPaths: [] }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  });

  const picture = await screen.findByRole(Gtk.AccessibleRole.IMG, { as: Gtk.Picture });
  expect(picture.getPaintable()?.getIntrinsicWidth()).toBe(3);

  // The wallpaper and its scrim never take the click that wakes the shield.
  await userEvent.click(await screen.findByText(shieldHint));
  expect(await screen.findByPlaceholderText("Password")).toBeVisible();

  writeFileSync(
    settingsPath,
    JSON.stringify({ wallpaper: { default: { path: image }, lockScreen: null } }),
  );

  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.IMG, { as: Gtk.Picture })).toBeNull(),
  );
});

test("returns to the shield when locked again directly after unlocking, as idle lock does", async () => {
  const monitor = firstMonitor();
  const state = Effect.runSync(
    SubscriptionRef.make<SessionLockState>({ locked: true, monitors: [monitor] }),
  );

  await renderLockScreen(<LockScreen />, {
    authenticate: (_user, password) => Effect.succeed(password === "ok"),
    changes: SubscriptionRef.changes(state),
    unlock: SubscriptionRef.set(state, { locked: false, monitors: [] }),
  });

  await userEvent.click(await screen.findByText(shieldHint));
  await userEvent.type(await screen.findByPlaceholderText("Password"), "ok{Enter}");
  await waitFor(() => expect(screen.queryByPlaceholderText("Password")).toBeNull());

  // Re-lock straight through SessionLock (skipping lockSession), the way idle locking does.
  await act(() => {
    Effect.runSync(SubscriptionRef.set(state, { locked: true, monitors: [monitor] }));
  });

  expect(await screen.findByText(shieldHint)).toBeVisible();
  expect(screen.queryByPlaceholderText("Password")).toBeNull();
});

test("cancels an in-flight unlock fade when a new lock event arrives, then unlocks on retry", async () => {
  const unlock = vi.fn(() => Effect.void);
  const lockEvents = Effect.runSync(Queue.unbounded<"lock" | "unlock">());

  await renderLockScreen(<LockScreen />, {
    authenticate: (_user, password) => Effect.succeed(password === "ok"),
    lockEvents: Stream.fromQueue(lockEvents),
    unlock: Effect.suspend(unlock),
    monitors: [firstMonitor()],
    areAnimationsEnabled: true,
  });

  const [window] = lockWindows();
  assert(window);
  await waitFor(() => expect(contentOpacity(window)).toBe(1));

  await userEvent.click(await screen.findByText(shieldHint));
  await userEvent.type(await screen.findByPlaceholderText("Password"), "ok{Enter}");

  // A lock signal arrives mid-fade (e.g. closing the lid right after pressing Enter).
  await act(() => {
    Effect.runSync(Queue.offer(lockEvents, "lock"));
  });

  // Back on the shield at full strength, and the cancelled fade never unlocks the session.
  expect(await screen.findByText(shieldHint)).toBeVisible();
  await waitFor(() => expect(contentOpacity(window)).toBe(1));
  await Effect.runPromise(Effect.sleep("250 millis"));
  expect(unlock).not.toHaveBeenCalled();

  // A second right password fades out and releases the lock cleanly.
  await userEvent.click(screen.getByText(shieldHint));
  await userEvent.type(await screen.findByPlaceholderText("Password"), "ok{Enter}");
  await waitFor(() => expect(unlock).toHaveBeenCalledOnce());
  expect(contentOpacity(window)).toBe(0);
});

test("cancels a password check still running when a new lock event arrives, then unlocks on retry", async () => {
  const unlock = vi.fn(() => Effect.void);
  const lockEvents = Effect.runSync(Queue.unbounded<"lock" | "unlock">());
  const firstCheck = Deferred.makeUnsafe<boolean>();
  const firstCheckInterrupted = vi.fn<() => void>();
  // The first check waits on PAM until the test lets it through, and the retry passes at once.
  const authenticate = vi
    .fn<Authenticator["Service"]["authenticate"]>(() => Effect.succeed(true))
    .mockReturnValueOnce(
      Deferred.await(firstCheck).pipe(Effect.onInterrupt(() => Effect.sync(firstCheckInterrupted))),
    );

  await renderLockScreen(<LockScreen />, {
    authenticate,
    lockEvents: Stream.fromQueue(lockEvents),
    unlock: Effect.suspend(unlock),
    monitors: [firstMonitor()],
  });

  await userEvent.click(await screen.findByText(shieldHint));
  const entry = await screen.findByPlaceholderText("Password");
  await userEvent.type(entry, "ok{Enter}");
  await waitFor(() => expect(entry).toBeDisabled());

  // A lock signal arrives while PAM is still checking (e.g. closing the lid right after Enter).
  await act(() => {
    Effect.runSync(Queue.offer(lockEvents, "lock"));
  });

  expect(await screen.findByText(shieldHint)).toBeVisible();
  await waitFor(() => expect(firstCheckInterrupted).toHaveBeenCalledOnce());

  // Even if PAM would now have accepted the old attempt, the session stays locked.
  Effect.runSync(Deferred.succeed(firstCheck, true));
  expect(unlock).not.toHaveBeenCalled();

  // A fresh attempt starts with an empty, enabled prompt and releases the lock.
  await userEvent.click(screen.getByText(shieldHint));
  const retryEntry = await screen.findByPlaceholderText("Password");
  expect(retryEntry).toHaveValue("");
  expect(retryEntry).toBeEnabled();
  await userEvent.type(retryEntry, "ok{Enter}");

  await waitFor(() => expect(unlock).toHaveBeenCalledOnce());
  expect(authenticate).toHaveBeenCalledTimes(2);
});

test("ignores a repeat submit while PAM is still checking, rather than restarting the check", async () => {
  const unlock = vi.fn(() => Effect.void);
  const check = Deferred.makeUnsafe<boolean>();
  const checkInterrupted = vi.fn<() => void>();
  const authenticate = vi.fn<Authenticator["Service"]["authenticate"]>(() =>
    Deferred.await(check).pipe(Effect.onInterrupt(() => Effect.sync(checkInterrupted))),
  );
  // The entry is insensitive while PAM checks, so the repeat goes through the registry, as a
  // second monitor's prompt or a stray Enter could.
  let submit: (password: string) => void = () => {};
  function SubmitHandle() {
    const registry = useContext(RegistryContext);
    submit = (password) => registry.set(submitLockPassword, password);
    return null;
  }

  await renderLockScreen(
    <>
      <LockScreen />
      <SubmitHandle />
    </>,
    { authenticate, unlock: Effect.suspend(unlock), monitors: [firstMonitor()] },
  );

  await userEvent.click(await screen.findByText(shieldHint));
  const entry = await screen.findByPlaceholderText("Password");
  await userEvent.type(entry, "ok{Enter}");
  await waitFor(() => expect(entry).toBeDisabled());

  await act(() => submit("ok"));

  expect(authenticate).toHaveBeenCalledOnce();
  expect(checkInterrupted).not.toHaveBeenCalled();

  Effect.runSync(Deferred.succeed(check, true));

  await waitFor(() => expect(unlock).toHaveBeenCalledOnce());
  expect(authenticate).toHaveBeenCalledOnce();
});
