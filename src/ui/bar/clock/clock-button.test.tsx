import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { fireEvent, getController, render, screen, userEvent, waitFor } from "@gtkx/testing";
import assert from "node:assert";
import { afterEach, expect, test, vi } from "vitest";
import { ClockButton } from "./clock-button.tsx";

afterEach(() => {
  vi.useRealTimers();
});

async function openClockPanel() {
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

// The date header stays mounted as a button, becoming interactive only away from today's month.
const todayButtonName = "Friday November 20, 2026";

function getTodayButton() {
  return screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: todayButtonName });
}

function clickButton(name: string) {
  return screen
    .findByRole(Gtk.AccessibleRole.BUTTON, { name })
    .then((button) => userEvent.click(button));
}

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

test("zooms out to pick a year and then a month", async () => {
  await openClockPanel();

  await clickButton("November");
  await clickButton("2026");
  expect(await screen.findByText("2020 – 2029")).toBeVisible();
  await clickButton("Next decade");
  expect(await screen.findByText("2030 – 2039")).toBeVisible();
  await clickButton("2031");
  await clickButton("Mar");

  expect(await screen.findByText("March 2031")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Next month" })).toBeVisible();
});

test("turns the date into a button back to today once the calendar leaves today's month", async () => {
  await openClockPanel();
  expect(getTodayButton().getCanTarget()).toBe(false);
  expect(getTodayButton().getFocusable()).toBe(false);

  await clickButton("Next month");
  await screen.findByText("December");
  expect(getTodayButton().getCanTarget()).toBe(true);
  await clickButton(todayButtonName);
  await screen.findByText("November");
  expect(getTodayButton().getCanTarget()).toBe(false);
  expect(getTodayButton().getFocusable()).toBe(false);

  // Zooming out on today's month leaves it too.
  await clickButton("November");
  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "2026" });
  expect(getTodayButton().getCanTarget()).toBe(true);
  await clickButton(todayButtonName);
  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "November" })).toBeVisible();
  expect(getTodayButton().getCanTarget()).toBe(false);

  // Focus stays inside the popover after clicking Today, so Escape still closes it.
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());
});

test("pages through the current view with the scroll wheel", async () => {
  await openClockPanel();
  let calendar: Gtk.Widget | null = screen.getByText("November");
  while (calendar !== null && !calendar.hasCssClass("hydatos-calendar")) {
    calendar = calendar.getParent();
  }
  assert(calendar);
  const scroll = getController(calendar, Gtk.EventControllerScroll);

  await fireEvent(scroll, "scroll", 0, 1);
  expect(await screen.findByText("December")).toBeVisible();

  await clickButton("December");
  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "2026" });
  await fireEvent(scroll, "scroll", 0, -1);
  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "2025" })).toBeVisible();
});

test("opens fresh on today's month each time, and Escape closes from years view", async () => {
  const clock = await openClockPanel();
  await clickButton("Next month");
  await clickButton("December");
  await clickButton("2026");
  expect(await screen.findByText("2020 – 2029")).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("No Notifications")).toBeNull());
  await userEvent.click(clock);

  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "November" })).toBeVisible();
  expect(getTodayButton().getCanTarget()).toBe(false);
});
