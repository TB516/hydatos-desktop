import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { act, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, SubscriptionRef } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { expect, test } from "vitest";
import { SystemUpdate } from "../../../services/system-update.ts";
import { powerConfirmation, requestPowerAction } from "../../../state/power.ts";
import type { PowerConfirmation } from "../../../state/power.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { UpdateIndicator } from "./update-indicator.tsx";

let confirmation: PowerConfirmation | null = null;
let cancelPowerAction: () => void = () => {};

function Harness() {
  confirmation = useAtomValue(powerConfirmation);
  const request = useAtomSet(requestPowerAction);
  cancelPowerAction = () => request(Atom.Reset);
  return null;
}

// SystemUpdate is a stand-in because staging an update needs a real bootc system. Its own test
// follows a stand-in systemd on a private bus.
test("shows while an update is staged, and asks to restart when clicked", async () => {
  const ready = Effect.runSync(SubscriptionRef.make(false));
  const systemUpdateLayer = Layer.succeed(
    SystemUpdate,
    SystemUpdate.of({ ready: SubscriptionRef.changes(ready) }),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, systemUpdateLayer]]}>
      <Harness />
      <UpdateIndicator />
    </RegistryProvider>,
  );

  const indicator = () =>
    screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "System update ready" });
  expect(indicator()).toBeNull();

  Effect.runSync(SubscriptionRef.set(ready, true));
  await userEvent.click(
    await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "System update ready" }),
  );

  await waitFor(() => expect(confirmation?.action).toBe("restart"));
  await act(() => cancelPowerAction());
  await waitFor(() => expect(confirmation).toBeNull());

  Effect.runSync(SubscriptionRef.set(ready, false));
  await waitFor(() => expect(indicator()).toBeNull());
});
