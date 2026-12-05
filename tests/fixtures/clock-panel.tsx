// Shared by the clock panel's component tests.

import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent } from "@gtkx/testing";
import { vi } from "vitest";
import { ClockButton } from "../../src/ui/bar/clock/clock-button.tsx";

/** Renders the clock on the default runtime on Friday, November 20, 2026, and opens its panel. */
export async function openClockPanel() {
  // Only the date is faked: the popover needs real timers to close.
  vi.useFakeTimers({ now: new Date("2026-11-20T12:00:00.000Z"), toFake: ["Date"] });
  await render(
    <RegistryProvider>
      <ClockButton />
    </RegistryProvider>,
  );
  const clock = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 12:00 PM" });
  await userEvent.click(clock);
  await screen.findByText("No Notifications");
  return clock;
}

export function clickButton(name: string) {
  return screen
    .findByRole(Gtk.AccessibleRole.BUTTON, { name })
    .then((button) => userEvent.click(button));
}
