import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { act, render, screen, waitFor } from "@gtkx/testing";
import { assert, expect, test } from "vitest";
import { powerConfirmation } from "../../state/power.ts";
import type { ConfirmablePowerAction, PowerConfirmation } from "../../state/power.ts";
import { PowerDialog } from "./power-dialog.tsx";

let setConfirmation: (value: PowerConfirmation | null) => void = () => {
  throw new Error("PowerDialog test harness is not mounted");
};

function Harness() {
  setConfirmation = useAtomSet(powerConfirmation);
  return null;
}

test("keeps a steady card and text width while the countdown ticks down", async () => {
  await render(
    <RegistryProvider>
      <Harness />
      <PowerDialog />
    </RegistryProvider>,
  );

  for (const action of [
    "restart",
    "power-off",
    "log-out",
  ] satisfies Array<ConfirmablePowerAction>) {
    await act(() => {
      setConfirmation({ action, secondsLeft: 60 });
    });

    const cancel = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Cancel" });
    const card = cancel.getParent()?.getParent();
    assert(card instanceof Gtk.Box);

    const label = await screen.findByText(/automatically in 60 seconds$/);
    const initialSize = await waitFor(() => {
      const width = card.getWidth();
      const height = card.getHeight();
      expect(width).toBeGreaterThan(0);
      expect(height).toBeGreaterThan(0);
      return { width, height };
    });
    const [, initialNaturalWidth] = label.measure(Gtk.Orientation.HORIZONTAL, -1);

    for (const secondsLeft of [59, 58, 51, 11, 10, 9, 1]) {
      await act(() => {
        setConfirmation({ action, secondsLeft });
      });

      const unit = secondsLeft === 1 ? "1 second" : `${secondsLeft} seconds`;
      await screen.findByText(new RegExp(`${unit}$`));

      await waitFor(() => {
        expect({ width: card.getWidth(), height: card.getHeight() }).toEqual(initialSize);
      });
      expect(label.measure(Gtk.Orientation.HORIZONTAL, -1)[1]).toBe(initialNaturalWidth);
    }
  }
});
