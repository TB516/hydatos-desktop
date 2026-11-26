import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent } from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { expect, test, vi } from "vitest";
import { Authenticator } from "../../services/authenticator.ts";
import { SessionLock } from "../../services/session-lock.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { LockScreenContent } from "./lock-screen.tsx";

// Authenticator is a stand-in because real PAM needs a real account's password, which the test
// sandbox doesn't have; its own test covers running the PAM helper. SessionLock is a stand-in so
// the test can see the unlock without locking the worker's compositor.
async function renderLockScreen(options: {
  authenticate: Authenticator["Service"]["authenticate"];
  unlock?: Effect.Effect<void>;
}) {
  const authLayer = Layer.succeed(
    Authenticator,
    Authenticator.of({ authenticate: options.authenticate }),
  );
  const lockLayer = Layer.succeed(
    SessionLock,
    SessionLock.of({
      changes: Stream.make({ locked: true, monitors: [] }),
      lock: Effect.void,
      unlock: options.unlock ?? Effect.void,
      assignWindow: () => Effect.void,
    }),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, Layer.mergeAll(authLayer, lockLayer)]]}>
      <LockScreenContent />
    </RegistryProvider>,
  );
}

test("opens on the shield, reveals unlock on click, shows error on wrong password, and unlocks on right password", async () => {
  const unlock = vi.fn(() => Effect.void);
  const authenticate = vi.fn((_user: string, password: string) =>
    Effect.succeed(password === "correct-horse"),
  );

  await renderLockScreen({
    authenticate,
    unlock: Effect.suspend(unlock),
  });

  const hint = await screen.findByText("Press any key or click to unlock");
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
