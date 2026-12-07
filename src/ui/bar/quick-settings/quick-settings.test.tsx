import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { expect, test } from "vitest";
import {
  barIcons,
  button,
  clickOver,
  closePanel,
  desktop,
  expectGone,
  homeVpn,
  laptop,
  openPanel,
  renderQuickSettings,
  tilePill,
} from "../../../../tests/fixtures/quick-settings.tsx";

test("keeps the bar button to the volume, the network, the machine's own battery and power", async () => {
  await renderQuickSettings({
    ...laptop,
    network: { ...laptop.network, vpns: [{ ...homeVpn, status: "connected" }] },
    bluetooth: {
      ...laptop.bluetooth,
      devices: laptop.bluetooth.devices.map((device) => ({ ...device, connected: true })),
    },
    powerProfiles: { ...laptop.powerProfiles, activeProfile: "power-saver" },
  });

  await waitFor(() =>
    expect(barIcons()).toEqual([
      "audio-volume-medium-symbolic",
      "network-wireless-signal-excellent-symbolic",
      "battery-good-symbolic",
      "system-shutdown-symbolic",
    ]),
  );
});

test("always shows power in the bar, even with nothing else to show", async () => {
  await renderQuickSettings({
    ...desktop,
    audio: { ...desktop.audio, speaker: null },
    network: { ...desktop.network, available: false },
  });

  await waitFor(() => expect(barIcons()).toEqual(["system-shutdown-symbolic"]));
});

test("hides the controls for hardware and services the machine doesn't have", async () => {
  await renderQuickSettings(desktop);
  await openPanel();

  const volume = await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" });
  expect(volume).toHaveValue(0.5);
  expect(await button("Lock")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Power" })).toBeVisible();

  expect(await button("Wired")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Keep Awake" })).toBeVisible();

  for (const slider of ["Microphone", "Brightness"]) {
    expect(screen.queryByRole(Gtk.AccessibleRole.SLIDER, { name: slider })).toBeNull();
  }
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Sound Output" })).toBeNull();
  for (const tile of ["Wi-Fi", "Bluetooth", "VPN", "Power Mode", "Keyboard", "Dark Style"]) {
    expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: tile })).toBeNull();
  }
  expect(screen.queryByText(/%$/)).toBeNull();
});

test("opens one drawer at a time and closes it with the panel", async () => {
  await renderQuickSettings(laptop);
  await openPanel();
  expect(await screen.findByText("64%")).toBeVisible();

  await userEvent.click(await button("Wi-Fi menu"));
  expect(await button("Cafe")).toBeVisible();

  // Another drawer's arrow fades with the rest, so it only closes the open drawer.
  await clickOver(await button("Bluetooth menu"));
  await expectGone("Cafe");
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Headset" })).toBeNull();

  await userEvent.click(await button("Bluetooth menu"));
  expect(await button("Headset")).toBeVisible();
  await userEvent.click(await button("Bluetooth menu"));
  await expectGone("Headset");

  await userEvent.click(await button("Wi-Fi menu"));
  expect(await button("Cafe")).toBeVisible();
  await closePanel();
  await openPanel();
  expect(await button("Wi-Fi menu")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Cafe" })).toBeNull();
});

test("a click or drag on a faded control only closes the open drawer", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  await userEvent.click(await button("Power"));
  expect(await button("Suspend")).toBeVisible();
  await clickOver(await button("Dark Style"));
  await expectGone("Suspend");

  await userEvent.click(await button("Power"));
  expect(await button("Suspend")).toBeVisible();
  await clickOver(await button("Lock"));
  await expectGone("Suspend");
  expect(await button("Lock")).toBeVisible();

  await userEvent.click(await button("Wi-Fi menu"));
  expect(await button("Cafe")).toBeVisible();
  await clickOver(await button("Mute"));
  await expectGone("Cafe");

  await userEvent.click(await button("Bluetooth menu"));
  expect(await button("Headset")).toBeVisible();
  await clickOver(screen.getByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" }));
  await expectGone("Headset");

  expect(controls.setDarkStyle).not.toHaveBeenCalled();
  expect(controls.lock).not.toHaveBeenCalled();
  expect(controls.toggleMute).not.toHaveBeenCalled();
  expect(controls.setVolume).not.toHaveBeenCalled();
});

test("a click on empty space in the panel closes the open drawer, but not one inside it", async () => {
  await renderQuickSettings(desktop);
  await openPanel();

  await userEvent.click(await button("Power"));
  expect(await button("Suspend")).toBeVisible();
  await userEvent.click(await screen.findByText("Power Off"));
  expect(await button("Suspend")).toBeVisible();

  // The blank space that keeps Lock and Power at the right, on a machine without batteries.
  const spacer = (await button("Lock")).getParent()?.getParent()?.getPrevSibling();
  if (!(spacer instanceof Gtk.Box)) {
    throw new Error("Expected the spacer left of Lock");
  }
  await userEvent.click(spacer);
  await expectGone("Suspend");
});

test("keeps the control whose drawer is open in use", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  await userEvent.click(await button("Wi-Fi menu"));
  await userEvent.click(await button("Wi-Fi"));
  await waitFor(() => expect(controls.setWifiEnabled).toHaveBeenCalledExactlyOnceWith(false));
  expect(await button("Cafe")).toBeVisible();
  await userEvent.click(await button("Wi-Fi menu"));
  await expectGone("Cafe");

  await userEvent.click(await button("Sound Output"));
  await userEvent.slide(
    await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" }),
    0.25,
  );
  await userEvent.click(await button("Mute"));
  await waitFor(() => {
    expect(controls.setVolume).toHaveBeenCalledExactlyOnceWith(0.25, 1);
    expect(controls.toggleMute).toHaveBeenCalledOnce();
  });
  expect(await button("Headphones")).toBeVisible();
});

test("sends toggles, picks and slider moves to the services", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  await userEvent.click(await button("Wi-Fi"));
  await userEvent.click(await button("Bluetooth"));
  await userEvent.slide(
    await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" }),
    0.25,
  );
  await userEvent.slide(screen.getByRole(Gtk.AccessibleRole.SLIDER, { name: "Brightness" }), 0.75);

  await userEvent.click(await button("Wi-Fi menu"));
  await userEvent.click(await button("Home"));
  await userEvent.click(await button("Cafe"));
  await userEvent.click(await button("Wi-Fi menu"));

  await userEvent.click(await button("Bluetooth menu"));
  await userEvent.click(await button("Headset"));
  await userEvent.click(await button("Bluetooth menu"));

  await userEvent.click(await button("Power Mode"));
  await userEvent.click(await button("Performance"));
  await userEvent.click(await button("Power Mode"));

  await userEvent.click(await button("Sound Output"));
  await userEvent.click(await button("Headphones"));

  await waitFor(() => {
    expect(controls.setWifiEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(controls.setBluetoothPowered).toHaveBeenCalledExactlyOnceWith(false);
    expect(controls.setVolume).toHaveBeenCalledExactlyOnceWith(0.25, 1);
    expect(controls.setBrightness).toHaveBeenCalledExactlyOnceWith(0.75);
    expect(controls.disconnectWifi).toHaveBeenCalledOnce();
    expect(controls.connectWifi).toHaveBeenCalledExactlyOnceWith("Cafe");
    expect(controls.setDeviceConnected).toHaveBeenCalledExactlyOnceWith(
      "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF",
      true,
    );
    expect(controls.setProfile).toHaveBeenCalledExactlyOnceWith("performance");
    expect(controls.setDefaultOutput).toHaveBeenCalledExactlyOnceWith(2);
  });
});

test("keeps the OSD hidden while the panel is open", async () => {
  await renderQuickSettings(laptop);
  const osdLevel = () => screen.queryByRole(Gtk.AccessibleRole.PROGRESS_BAR, { name: "Level" });

  await openPanel();
  await userEvent.click(await button("Mute"));
  expect(osdLevel()).toBeNull();

  await closePanel();
  await userEvent.click(await button("Mute key"));
  await waitFor(() => expect(osdLevel()).not.toBeNull());
});

/** The pill around a quick toggle's button, which carries `.active` while the feature is on. */

test("turns the dark style and Keep Awake on and off", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  await userEvent.click(await button("Dark Style"));
  await waitFor(() => expect(controls.setDarkStyle).toHaveBeenCalledExactlyOnceWith(true));

  expect(await tilePill("Keep Awake")).not.toHaveClass("active");
  await userEvent.click(await button("Keep Awake"));
  await waitFor(async () => expect(await tilePill("Keep Awake")).toHaveClass("active"));
  await userEvent.click(await button("Keep Awake"));
  await waitFor(async () => expect(await tilePill("Keep Awake")).not.toHaveClass("active"));
});
