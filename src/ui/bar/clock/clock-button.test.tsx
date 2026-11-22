import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent } from "@gtkx/testing";
import { afterEach, expect, test, vi } from "vitest";
import { ClockButton } from "./clock-button.tsx";

afterEach(() => {
  vi.useRealTimers();
});

test("shows the time, keeps it current, and opens a calendar that changes month", async () => {
  // Half a second before the minute, which findBy queries advance past as they poll.
  vi.useFakeTimers({ now: new Date("2026-11-20T15:07:59.500Z") });
  await render(
    <RegistryProvider>
      <ClockButton />
    </RegistryProvider>,
  );

  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 3:07 PM" });
  const clock = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Nov 20 3:08 PM" });

  await userEvent.click(clock);

  expect(await screen.findByText("No Notifications")).toBeVisible();
  expect(screen.getByText("November")).toBeVisible();
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Next month" }));
  expect(await screen.findByText("December")).toBeVisible();
});
