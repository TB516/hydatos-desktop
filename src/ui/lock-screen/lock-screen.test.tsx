import { RegistryProvider } from "@effect/atom-react";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import { fireEvent, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Schema, Stream } from "effect";
import type { ReactNode } from "react";
import { assert, expect, onTestFinished, test, vi } from "vitest";
import { swaymsg } from "../../../tests/fixtures/sway.ts";
import { Authenticator } from "../../services/authenticator.ts";
import { Logind } from "../../services/logind.ts";
import { SessionLock } from "../../services/session-lock.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { LockScreen, LockScreenContent } from "./lock-screen.tsx";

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
    monitors?: ReadonlyArray<Gdk.Monitor>;
  },
) {
  const authLayer = Layer.succeed(
    Authenticator,
    Authenticator.of({ authenticate: options.authenticate }),
  );
  const lockLayer = Layer.succeed(
    SessionLock,
    SessionLock.of({
      changes: Stream.make({ locked: true, monitors: options.monitors ?? [] }),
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
      initialValues={[[shellRuntime.layer, Layer.mergeAll(authLayer, lockLayer, logindLayer)]]}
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
  await userEvent.type(entry, "wrong");
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Unlock" }));

  expect(await screen.findByText("Sorry, that didn't work. Please try again.")).toBeVisible();
  expect(unlock).not.toHaveBeenCalled();

  await userEvent.type(entry, "correct-horse");
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Unlock" }));

  expect(authenticate).toHaveBeenCalledTimes(2);
  expect(unlock).toHaveBeenCalledOnce();
});

test("wakes on the first key without a click, typing it, and wakes again after Escape", async () => {
  await renderLockScreen(<LockScreenContent />, { authenticate: () => Effect.succeed(false) });
  await screen.findByText(shieldHint);

  // No target: the keys go to whatever has focus, as they do from the compositor.
  await userEvent.keyboard("h");

  const entry = await screen.findByPlaceholderText("Password");
  expect(entry).toHaveFocus();
  expect(entry).toHaveValue("h");

  await userEvent.keyboard("{Escape}");
  await screen.findByText(shieldHint);

  await userEvent.keyboard("j");

  expect(await screen.findByPlaceholderText("Password")).toHaveValue("j");
});

test("a shortcut wakes the shield without typing its key", async () => {
  await renderLockScreen(<LockScreenContent />, { authenticate: () => Effect.succeed(false) });
  await screen.findByText(shieldHint);

  await userEvent.keyboard("{Control>}c{/Control}");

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

  // A key on the second monitor wakes both, and it lands in that monitor's prompt.
  await userEvent.keyboard(secondHint, "p");

  const entries = await screen.findAllByPlaceholderText("Password");
  expect(entries).toHaveLength(monitors.length);
  const [firstEntry, secondEntry] = entries;
  assert(firstEntry && secondEntry);
  expect(secondEntry).toHaveValue("p");

  await userEvent.type(secondEntry, "w");
  expect(firstEntry).toHaveValue("pw");

  // Focus moving to the first monitor mid-password carries on after what's there. `type` would
  // move the cursor to the end itself, so this types at the entry's own cursor, as a key does.
  assert(firstEntry instanceof Gtk.PasswordEntry);
  const firstText = firstEntry.getDelegate();
  assert(firstText);
  await fireEvent(firstText, "insert-at-cursor", "X");
  expect(firstEntry).toHaveValue("pwX");

  // Submitting on the first monitor sends what was typed on both.
  const [firstUnlock] = screen.getAllByRole(Gtk.AccessibleRole.BUTTON, { name: "Unlock" });
  assert(firstUnlock);
  await userEvent.click(firstUnlock);

  expect(authenticate).toHaveBeenCalledWith(expect.any(String), "pwX");
});
