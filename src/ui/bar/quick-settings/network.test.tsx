import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { expect, test } from "vitest";
import {
  button,
  desktop,
  expectGone,
  gamingDesktop,
  homeVpn,
  laptop,
  openPanel,
  renderQuickSettings,
  tilePill,
  workVpn,
} from "../../../../tests/fixtures/quick-settings.tsx";
import { networkIconName } from "./network.tsx";

test("shows why the bar's network icon isn't connected, and hides it without NetworkManager", () => {
  const offline = { ...laptop.network, primary: { type: "none" }, wifiNetworks: [] } as const;

  expect(networkIconName({ ...desktop.network, available: false })).toBeNull();
  expect(networkIconName({ ...offline, wired: { status: "connecting", name: "Wired" } })).toBe(
    "network-wired-acquiring-symbolic",
  );
  expect(networkIconName({ ...offline, wired: { status: "disconnected", name: "eth0" } })).toBe(
    "network-wired-disconnected-symbolic",
  );
  expect(networkIconName({ ...desktop.network, primary: { type: "none" }, wired: null })).toBe(
    "network-wired-disconnected-symbolic",
  );
  expect(networkIconName({ ...offline, wifiEnabled: false })).toBe(
    "network-wireless-disabled-symbolic",
  );
  expect(networkIconName(offline)).toBe("network-wireless-offline-symbolic");
});

test("asks for a new personal network's password, and leaves enterprise networks to Settings", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();
  await userEvent.click(await button("Wi-Fi menu"));

  const office = await button("Office");
  expect(office).toHaveAccessibleState(Gtk.AccessibleState.DISABLED, true);
  expect(office.getCanTarget()).toBe(false);
  expect(office.getFocusable()).toBe(false);
  expect(screen.getByText("Needs Settings")).toBeVisible();
  expect(await button("Neighbour")).toBeEnabled();

  await userEvent.click(await button("Neighbour"));
  await expectGone("Lock");
  expect(await screen.findByText("Enter password for Neighbour")).toBeVisible();
  expect(controls.connectWifi).not.toHaveBeenCalled();
});

test("disconnects the wired network from a pill without a drawer", async () => {
  const controls = await renderQuickSettings(desktop);
  await openPanel();

  expect(await tilePill("Wired")).toHaveClass("active");
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Wired menu" })).toBeNull();
  await userEvent.click(await button("Wired"));

  await waitFor(() => expect(controls.setWiredEnabled).toHaveBeenCalledExactlyOnceWith(false));
});

test("connects a lone saved VPN from the whole pill", async () => {
  const controls = await renderQuickSettings({
    ...desktop,
    network: { ...desktop.network, vpns: [workVpn] },
  });
  await openPanel();

  expect(await screen.findByText("Work VPN")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "VPN menu" })).toBeNull();
  await userEvent.click(await button("VPN"));

  await waitFor(() =>
    expect(controls.setVpnActive).toHaveBeenCalledExactlyOnceWith("work-vpn", true),
  );
});

test("opens the drawer to pick one of several VPNs while none is in use", async () => {
  const controls = await renderQuickSettings(gamingDesktop);
  await openPanel();

  await userEvent.click(await button("VPN"));
  await userEvent.click(await button("Home VPN"));

  await waitFor(() =>
    expect(controls.setVpnActive).toHaveBeenCalledExactlyOnceWith("home-vpn", true),
  );
});

test("disconnects every VPN in use from the pill", async () => {
  const controls = await renderQuickSettings({
    ...gamingDesktop,
    network: {
      ...gamingDesktop.network,
      vpns: [
        { ...homeVpn, status: "connected" },
        { ...workVpn, status: "connecting" },
      ],
    },
  });
  await openPanel();
  expect(await screen.findByText("2 Active")).toBeVisible();
  await userEvent.click(await button("VPN"));

  await waitFor(() => {
    expect(controls.setVpnActive).toHaveBeenCalledTimes(2);
    expect(controls.setVpnActive).toHaveBeenCalledWith("home-vpn", false);
    expect(controls.setVpnActive).toHaveBeenCalledWith("work-vpn", false);
  });
});
