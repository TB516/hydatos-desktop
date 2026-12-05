import * as Gtk from "@gtkx/gi/gtk";
import { getWidgetText, screen, userEvent, waitFor, within } from "@gtkx/testing";
import { expect, test } from "vitest";
import {
  button,
  expectGone,
  gamingDesktop,
  laptop,
  manyPeripherals,
  noBattery,
  openPanel,
  renderQuickSettings,
} from "../../../../tests/fixtures/quick-settings.tsx";

test("shows the batteries in one capsule that opens the Batteries drawer", async () => {
  await renderQuickSettings(laptop);
  // The bar keeps to the laptop's own battery.
  expect(screen.getByText("64%")).toBeVisible();
  expect(screen.queryByText("18%")).toBeNull();

  await openPanel();
  const capsule = await button("Batteries: Laptop Battery 64%, MX Master 3S 18%, DualSense 92%");
  expect(within(capsule).getAllByText(/%$/).map(getWidgetText)).toEqual(["64%", "18%", "92%"]);
  expect(within(capsule).queryByText(/^\+/)).toBeNull();
  expect(within(capsule).getByText("18%").getParent()).toHaveClass("hydatos-battery", "low");
  expect(within(capsule).getByText("92%").getParent()).toHaveClass("hydatos-battery", "charging");

  await userEvent.click(capsule);
  expect(await screen.findByText("Laptop Battery")).toBeVisible();
  expect(screen.getByText("1 hour remaining")).toBeVisible();
  expect(screen.getByText("Low battery")).toBeVisible();
  expect(screen.getByText("Charging")).toBeVisible();
  expect(screen.getByText("MX Master 3S").getParent()?.getParent()).toHaveClass(
    "hydatos-battery-row",
    "low",
  );

  await userEvent.click(capsule);
  await waitFor(() => expect(screen.queryByText("Laptop Battery")).toBeNull());
});

test("counts the batteries the capsule has no room for, and lists them all in the drawer", async () => {
  await renderQuickSettings({
    ...gamingDesktop,
    battery: { ...noBattery, peripherals: manyPeripherals },
  });
  await openPanel();

  const capsule = await button("Batteries: MX Master 3S 18%, WH-1000XM5 45%, Pixel 9 70%, +2 more");
  expect(within(capsule).getAllByText(/%$/).map(getWidgetText)).toEqual(["18%", "45%", "70%"]);
  expect(within(capsule).getByText("+2")).toBeVisible();

  await userEvent.click(capsule);
  expect(await screen.findByText("Keychron K3")).toBeVisible();
  expect(screen.getByText("Fully charged")).toBeVisible();
  // Discharging without an estimate says nothing more.
  expect(screen.getAllByText(/^(Low battery|Charging|Fully charged)$/).map(getWidgetText)).toEqual([
    "Low battery",
    "Charging",
    "Fully charged",
  ]);
  expect(screen.queryByText("Laptop Battery")).toBeNull();
});

test("closes the Batteries drawer for good when the last device disconnects", async () => {
  const controls = await renderQuickSettings(gamingDesktop);
  const capsuleName = "Batteries: MX Master 3S 18%, DualSense 92%";
  await openPanel();

  await userEvent.click(await button(capsuleName));
  const drawer = (await screen.findByText("Batteries")).getAncestor(Gtk.Revealer);
  if (!(drawer instanceof Gtk.Revealer)) {
    throw new Error("The Batteries drawer isn't in a revealer");
  }
  expect(drawer.getRevealChild()).toBe(true);

  controls.setBattery(noBattery);
  await expectGone(capsuleName);
  expect(drawer.getRevealChild()).toBe(false);

  // Coming back doesn't open the drawer again.
  controls.setBattery(gamingDesktop.battery);
  expect(await button(capsuleName)).toBeVisible();
  expect(drawer.getRevealChild()).toBe(false);
});
