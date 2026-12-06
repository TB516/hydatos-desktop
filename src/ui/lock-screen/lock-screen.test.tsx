import { RegistryProvider } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { act, fireEvent, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Schema, Stream, SubscriptionRef } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReactNode } from "react";
import { assert, expect, onTestFinished, test, vi } from "vitest";
import { defaultSettingsLayer } from "../../../tests/fixtures/settings.ts";
import { swaymsg } from "../../../tests/fixtures/sway.ts";
import { Authenticator } from "../../services/authenticator.ts";
import { Logind } from "../../services/logind.ts";
import { SessionLock } from "../../services/session-lock.ts";
import type { SessionLockState } from "../../services/session-lock.ts";
import { Settings } from "../../services/settings/settings.ts";
import { shellRuntime } from "../../state/runtime.ts";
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
    monitors?: ReadonlyArray<Gdk.Monitor>;
    settings?: Layer.Layer<Settings>;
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
      lockEvents: Stream.empty,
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
  );
}

const Outputs = Schema.Array(Schema.Struct({ name: Schema.String }));

function outputNames(): Array<string> {
  const outputs = Schema.decodeSync(Schema.fromJsonString(Outputs))(swaymsg("-t", "get_outputs"));
  return outputs.map((output) => output.name);
}

function gdkMonitor(connector: string): Gdk.Monitor | undefined {
  const monitors = Gdk.Display.getDefault()?.getMonitors();

  for (let index = 0; index < (monitors?.getNItems() ?? 0); index++) {
    const monitor = monitors?.getItem(index);

    if (monitor instanceof Gdk.Monitor && monitor.getConnector() === connector) {
      return monitor;
    }
  }

  return undefined;
}

/** Adds a headless monitor to the worker's sway for this test, and returns GDK's view of it. */
async function addMonitor(): Promise<Gdk.Monitor> {
  const before = new Set(outputNames());
  swaymsg("create_output");

  const connector = outputNames().find((name) => !before.has(name));

  if (connector === undefined) {
    throw new Error("create_output added no output");
  }

  // Registered before waiting on GDK, so a timeout still removes the output, and waits for GDK to
  // drop it, so the next test doesn't see it.
  onTestFinished(async () => {
    swaymsg("output", connector, "unplug");
    await waitFor(() => expect(gdkMonitor(connector)).toBeUndefined());
  });

  return waitFor(() => {
    const monitor = gdkMonitor(connector);
    assert(monitor, `GDK has no monitor for ${connector}`);
    return monitor;
  });
}

function firstMonitor(): Gdk.Monitor {
  const monitor = Gdk.Display.getDefault()?.getMonitors().getItem(0);

  if (!(monitor instanceof Gdk.Monitor)) {
    throw new Error("The worker's sway has no monitor");
  }

  return monitor;
}

test("opens on the shield, reveals unlock on click, shows error on wrong password, and unlocks on right password", async () => {
  const unlock = vi.fn(() => Effect.void);
  const authenticate = vi.fn((_user: string, password: string) =>
    Effect.succeed(password === "correct-horse"),
  );

  await renderLockScreen(<LockScreenContent />, {
    authenticate,
    unlock: Effect.suspend(unlock),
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
  expect(unlock).toHaveBeenCalledOnce();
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

test("every monitor can wake the lock screen, and they share the prompt", async () => {
  const authenticate = vi.fn(() => Effect.succeed(false));
  const monitors = [firstMonitor(), await addMonitor()];

  await renderLockScreen(<LockScreen />, { authenticate, monitors });

  const hints = await screen.findAllByText(shieldHint);
  expect(hints).toHaveLength(monitors.length);
  const [, secondHint] = hints;
  assert(secondHint);

  // The compositor gives the keyboard to the second monitor's surface, as when the user's there.
  const secondWindow = secondHint.getRoot();
  assert(secondWindow instanceof Gtk.Window);
  secondWindow.setTitle("second-lock");
  await waitFor(() => swaymsg('[title="second-lock"]', "focus"));
  await waitFor(() => expect(secondWindow.isActive()).toBe(true));

  // A key on the second monitor wakes both.
  await userEvent.keyboard(secondHint, "p");

  const entries = await screen.findAllByPlaceholderText("Password");
  expect(entries).toHaveLength(monitors.length);
  const [firstEntry, secondEntry] = entries;
  assert(firstEntry && secondEntry);

  await userEvent.type(secondEntry, "pw");
  expect(firstEntry).toHaveValue("pw");

  // Focus moving to the first monitor mid-password carries on after what's there. `type` would
  // move the cursor to the end itself, so this types at the entry's own cursor, as a key does.
  assert(firstEntry instanceof Gtk.PasswordEntry);
  const firstText = firstEntry.getDelegate();
  assert(firstText);
  await fireEvent(firstText, "insert-at-cursor", "X");
  expect(firstEntry).toHaveValue("pwX");

  // Submitting on the first monitor sends what was typed on both.
  await userEvent.keyboard(firstEntry, "{Enter}");

  expect(authenticate).toHaveBeenCalledWith(expect.any(String), "pwX");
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
