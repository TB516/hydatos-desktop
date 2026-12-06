import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton } from "@gtkx/jsx/gtk";
import { getWidgetText, render, screen, userEvent, waitFor, within } from "@gtkx/testing";
import { Effect, Latch, Layer, Stream, SubscriptionRef } from "effect";
import { expect, test, vi } from "vitest";
import { Audio, type AudioDevice, type AudioState } from "../../../services/audio/audio.ts";
import { Battery, type BatteryState, type PeripheralBattery } from "../../../services/battery.ts";
import { Bluetooth, type BluetoothState } from "../../../services/bluetooth.ts";
import { Brightness } from "../../../services/brightness.ts";
import { DarkStyle, type DarkStyleState } from "../../../services/dark-style.ts";
import {
  KeyboardBacklight,
  type KeyboardBacklightState,
} from "../../../services/keyboard-backlight.ts";
import { Logind } from "../../../services/logind.ts";
import {
  Network,
  type NetworkState,
  type VpnConnection,
} from "../../../services/network/network.ts";
import { PowerProfiles, type PowerProfilesState } from "../../../services/power-profiles.ts";
import { SessionLock } from "../../../services/session-lock.ts";
import { toggleSpeakerMute } from "../../../state/audio.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { Osd } from "../../osd/osd.tsx";
import { WifiPasswordDialog } from "../../network/wifi-password-dialog.tsx";
import { PowerDialog } from "../../power/power-dialog.tsx";
import { networkIconName } from "./network.tsx";
import { QuickSettings } from "./quick-settings.tsx";
import { defaultSettingsLayer } from "../../../../tests/fixtures/settings.ts";

/** What the stand-in services report. */
type Machine = {
  readonly audio: AudioState;
  readonly network: NetworkState;
  readonly bluetooth: BluetoothState;
  readonly battery: BatteryState;
  readonly powerProfiles: PowerProfilesState;
  readonly brightness: number | null;
  readonly keyboardBacklight: KeyboardBacklightState;
  readonly darkStyle: DarkStyleState;
};

const speakers: AudioDevice = {
  id: 1,
  name: "speakers",
  description: "Speakers",
  volume: 0.5,
  muted: false,
};

const headphones: AudioDevice = {
  id: 2,
  name: "headphones",
  description: "Headphones",
  volume: 0.3,
  muted: false,
};

const internalMic: AudioDevice = {
  id: 3,
  name: "internal-mic",
  description: "Internal Microphone",
  volume: 0.7,
  muted: false,
};

const headsetMic: AudioDevice = {
  id: 4,
  name: "headset-mic",
  description: "Headset Microphone",
  volume: 0.4,
  muted: false,
};

const homeVpn: VpnConnection = { uuid: "home-vpn", name: "Home VPN", status: "disconnected" };
const workVpn: VpnConnection = { uuid: "work-vpn", name: "Work VPN", status: "disconnected" };

const mouse: PeripheralBattery = {
  id: "/org/freedesktop/UPower/devices/mouse_mx",
  name: "MX Master 3S",
  kind: "mouse",
  percentage: 18,
  state: "discharging",
  iconName: "battery-caution-symbolic",
};

const controller: PeripheralBattery = {
  id: "/org/freedesktop/UPower/devices/gaming_input_dualsense",
  name: "DualSense",
  kind: "gaming-input",
  percentage: 92,
  state: "charging",
  iconName: "battery-full-charging-symbolic",
};

// Lowest charge first, as the UPower service sorts them.
const peripherals: ReadonlyArray<PeripheralBattery> = [mouse, controller];

/** More devices than the header's capsule has room for. */
const manyPeripherals: ReadonlyArray<PeripheralBattery> = [
  mouse,
  {
    id: "/org/freedesktop/UPower/devices/headphones_wh1000",
    name: "WH-1000XM5",
    kind: "headphones",
    percentage: 45,
    state: "discharging",
    iconName: "battery-good-symbolic",
  },
  {
    id: "/org/freedesktop/UPower/devices/phone_pixel",
    name: "Pixel 9",
    kind: "phone",
    percentage: 70,
    state: "discharging",
    iconName: "battery-good-symbolic",
  },
  controller,
  {
    id: "/org/freedesktop/UPower/devices/keyboard_k3",
    name: "Keychron K3",
    kind: "keyboard",
    percentage: 100,
    state: "fully-charged",
    iconName: "battery-full-charged-symbolic",
  },
];

const noBattery: BatteryState = {
  present: false,
  onBattery: false,
  percentage: 0,
  state: "unknown",
  timeToEmptySeconds: null,
  timeToFullSeconds: null,
  iconName: "battery-missing-symbolic",
  peripherals: [],
};

/** A desktop with wired networking and speakers, and nothing else. */
const desktop: Machine = {
  audio: {
    available: true,
    speaker: speakers,
    outputs: [speakers],
    microphone: null,
    inputs: [],
    privacy: [],
  },
  network: {
    available: true,
    primary: { type: "ethernet", name: "Wired", interfaceName: "eth0" },
    wifiAvailable: false,
    wifiEnabled: false,
    wifiHardwareEnabled: true,
    wifiNetworks: [],
    wired: { status: "connected", name: "Wired" },
    vpns: [],
  },
  bluetooth: { available: false, powered: false, devices: [] },
  battery: noBattery,
  powerProfiles: { available: false, activeProfile: null, profiles: [], performanceDegraded: null },
  brightness: null,
  keyboardBacklight: { available: false, level: 0, steps: 0 },
  darkStyle: { available: false, enabled: false },
};

/** A desktop with wireless controllers, saved VPNs and GNOME's desktop settings. */
const gamingDesktop: Machine = {
  ...desktop,
  network: { ...desktop.network, vpns: [homeVpn, workVpn] },
  battery: { ...noBattery, peripherals },
  darkStyle: { available: true, enabled: false },
};

const laptop: Machine = {
  audio: {
    available: true,
    speaker: speakers,
    outputs: [headphones, speakers],
    microphone: internalMic,
    inputs: [headsetMic, internalMic],
    privacy: [],
  },
  network: {
    available: true,
    primary: { type: "wifi", ssid: "Home", strength: 90 },
    wifiAvailable: true,
    wifiEnabled: true,
    wifiHardwareEnabled: true,
    wifiNetworks: [
      { ssid: "Home", strength: 90, security: "psk", connected: true, saved: true },
      { ssid: "Cafe", strength: 40, security: "none", connected: false, saved: false },
      { ssid: "Neighbour", strength: 35, security: "psk", connected: false, saved: false },
      { ssid: "Office", strength: 30, security: "enterprise", connected: false, saved: false },
    ],
    wired: null,
    vpns: [],
  },
  bluetooth: {
    available: true,
    powered: true,
    devices: [
      {
        path: "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF",
        address: "AA:BB:CC:DD:EE:FF",
        name: "Headset",
        icon: "audio-headset",
        connected: false,
        battery: 80,
      },
    ],
  },
  battery: {
    present: true,
    onBattery: true,
    percentage: 64,
    state: "discharging",
    timeToEmptySeconds: 3_600,
    timeToFullSeconds: null,
    iconName: "battery-good-symbolic",
    peripherals,
  },
  powerProfiles: {
    available: true,
    activeProfile: "balanced",
    profiles: ["power-saver", "balanced", "performance"],
    performanceDegraded: null,
  },
  brightness: 0.5,
  keyboardBacklight: { available: true, level: 1 / 3, steps: 3 },
  darkStyle: { available: true, enabled: false },
};

// Every service is a stand-in. NetworkManager and UPower can't run privately in the local tier,
// and the other services' own tests cover talking to their daemons, so these report a made-up
// machine and record which controls the panel calls. They also keep a test from ever toggling
// real Wi-Fi, wired networking, VPNs, Bluetooth, the dark style or power.
async function renderQuickSettings(machine: Machine) {
  // The backlight, which the brightness keys or another program may also change.
  let backlight = machine.brightness;
  // Connected devices come and go.
  const battery = Effect.runSync(SubscriptionRef.make(machine.battery));
  // UPower reports the keyboard backlight's new level a moment after a change returns. Closing
  // this holds that report back, so a test can see the panel in between.
  const keyboardBacklightReport = Latch.makeUnsafe(true);
  const keyboardBacklight = Effect.runSync(SubscriptionRef.make(machine.keyboardBacklight));

  const controls = {
    setVolume: vi.fn((_volume: number) => Effect.succeed(null)),
    toggleMute: vi.fn(() => {}),
    setDefaultOutput: vi.fn((_id: number) => Effect.void),
    toggleMicMute: vi.fn(() => {}),
    setMicVolume: vi.fn((_volume: number) => Effect.succeed(null)),
    setDefaultInput: vi.fn((_id: number) => Effect.void),
    setWifiEnabled: vi.fn((_enabled: boolean) => Effect.void),
    connectWifi: vi.fn((_ssid: string) => Effect.void),
    connectWifiWithPassword: vi.fn((_ssid: string, _password: string) => Effect.void),
    disconnectWifi: vi.fn(() => Effect.void),
    setWiredEnabled: vi.fn((_enabled: boolean) => Effect.void),
    setVpnActive: vi.fn((_uuid: string, _active: boolean) => Effect.void),
    setKeyboardBacklight: vi.fn((level: number) =>
      keyboardBacklightReport.await.pipe(
        Effect.andThen(SubscriptionRef.update(keyboardBacklight, (state) => ({ ...state, level }))),
        Effect.forkDetach,
        Effect.asVoid,
      ),
    ),
    setDarkStyle: vi.fn((_enabled: boolean) => Effect.void),
    setBluetoothPowered: vi.fn((_powered: boolean) => Effect.void),
    setDeviceConnected: vi.fn((_path: string, _connected: boolean) => Effect.void),
    setProfile: vi.fn((_profile: string) => Effect.void),
    setBrightness: vi.fn((_fraction: number) => Effect.succeed(machine.brightness)),
    suspend: vi.fn(() => {}),
    reboot: vi.fn(() => {}),
    powerOff: vi.fn(() => {}),
    logout: vi.fn(() => {}),
    lock: vi.fn(() => {}),
    setBacklight: (level: number) => {
      backlight = level;
    },
    setBattery: (state: BatteryState) => Effect.runSync(SubscriptionRef.set(battery, state)),
    keyboardBacklightReport,
  };

  const services = Layer.mergeAll(
    defaultSettingsLayer,
    Layer.succeed(
      Audio,
      Audio.of({
        changes: Stream.make(machine.audio),
        setVolume: controls.setVolume,
        capVolume: () => Effect.succeed(machine.audio.speaker),
        stepVolume: () => Effect.succeed(machine.audio.speaker),
        toggleMute: Effect.sync(controls.toggleMute).pipe(Effect.as(machine.audio.speaker)),
        toggleMicMute: Effect.sync(controls.toggleMicMute).pipe(
          Effect.as(machine.audio.microphone),
        ),
        setMicVolume: controls.setMicVolume,
        setDefaultOutput: controls.setDefaultOutput,
        setDefaultInput: controls.setDefaultInput,
      }),
    ),
    Layer.succeed(
      Network,
      Network.of({
        changes: Stream.make(machine.network),
        setWifiEnabled: controls.setWifiEnabled,
        connectWifi: controls.connectWifi,
        connectWifiWithPassword: controls.connectWifiWithPassword,
        disconnectWifi: Effect.suspend(() => controls.disconnectWifi()),
        requestScan: Effect.void,
        setWiredEnabled: controls.setWiredEnabled,
        setVpnActive: controls.setVpnActive,
      }),
    ),
    Layer.succeed(
      Bluetooth,
      Bluetooth.of({
        changes: Stream.make(machine.bluetooth),
        setPowered: controls.setBluetoothPowered,
        setDeviceConnected: controls.setDeviceConnected,
      }),
    ),
    Layer.succeed(Battery, Battery.of({ changes: SubscriptionRef.changes(battery) })),
    Layer.succeed(
      KeyboardBacklight,
      KeyboardBacklight.of({
        changes: SubscriptionRef.changes(keyboardBacklight),
        setLevel: controls.setKeyboardBacklight,
      }),
    ),
    Layer.succeed(
      DarkStyle,
      DarkStyle.of({
        changes: Stream.make(machine.darkStyle),
        setEnabled: controls.setDarkStyle,
      }),
    ),
    Layer.succeed(
      PowerProfiles,
      PowerProfiles.of({
        changes: Stream.make(machine.powerProfiles),
        setProfile: controls.setProfile,
      }),
    ),
    Layer.succeed(
      Brightness,
      Brightness.of({
        level: Effect.sync(() => backlight),
        step: () => Effect.succeed(machine.brightness),
        setLevel: controls.setBrightness,
        dim: () => Effect.succeed(null),
        restore: () => Effect.void,
      }),
    ),
    Layer.succeed(
      Logind,
      Logind.of({
        session: Effect.succeed(null),
        lockEvents: Stream.empty,
        sleepInhibited: Stream.make(false),
        setBrightness: () => Effect.void,
        suspend: Effect.sync(controls.suspend),
        reboot: Effect.sync(controls.reboot),
        powerOff: Effect.sync(controls.powerOff),
        logout: Effect.sleep("10 millis").pipe(Effect.andThen(Effect.sync(controls.logout))),
      }),
    ),
    Layer.succeed(
      SessionLock,
      SessionLock.of({
        changes: Stream.make({ locked: false, monitors: [] }),
        lock: Effect.sync(controls.lock),
        unlock: Effect.void,
        assignWindow: () => Effect.void,
      }),
    ),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, services]]}>
      <GtkBox>
        <QuickSettings />
        <MuteKey />
        <Osd />
      </GtkBox>
      <PowerDialog />
      <WifiPasswordDialog />
    </RegistryProvider>,
  );

  return controls;
}

/** Stands in for the mute media key, which runs the same action as the panel's mute button. */
function MuteKey() {
  const mute = useAtomSet(toggleSpeakerMute);
  return <GtkButton label="Mute key" onClicked={() => mute()} />;
}

function button(name: string) {
  return screen.findByRole(Gtk.AccessibleRole.BUTTON, { name });
}

function openPanel() {
  return userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Quick Settings" }));
}

async function closePanel() {
  await userEvent.keyboard("{Escape}");
  await expectGone("Lock");
}

/**
 * Clicks where a real pointer over `widget` lands: on the widget, or while it can't take pointer
 * input, like a faded control, on the nearest ancestor that can.
 */
async function clickOver(widget: Gtk.Widget) {
  let target = widget;

  for (let current: Gtk.Widget | null = widget; current !== null; current = current.getParent()) {
    if (!current.getCanTarget()) {
      target = current.getParent() ?? current;
    }
  }

  await userEvent.click(target);
}

async function expectGone(name: string) {
  await waitFor(() => expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name })).toBeNull());
}

/** The icon names in the bar button, leaving out the panel. */
function barIcons(): ReadonlyArray<string> {
  const names: Array<string> = [];
  const visit = (widget: Gtk.Widget) => {
    if (widget instanceof Gtk.Popover) {
      return;
    }
    if (widget instanceof Gtk.Image) {
      names.push(widget.getIconName() ?? "");
    }
    for (let child = widget.getFirstChild(); child !== null; child = child.getNextSibling()) {
      visit(child);
    }
  };

  visit(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Quick Settings" }));
  return names;
}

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

test("closes the panel before locking or running a power action", async () => {
  const controls = await renderQuickSettings(laptop);

  await openPanel();
  await userEvent.click(await button("Lock"));
  await expectGone("Lock");
  await waitFor(() => expect(controls.lock).toHaveBeenCalledOnce());

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Suspend"));
  await expectGone("Lock");
  await waitFor(() => expect(controls.suspend).toHaveBeenCalledOnce());
  // Suspending doesn't end the session, so it doesn't ask first.
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Cancel" })).toBeNull();
});

test("asks before restarting, powering off or logging out, and Cancel or Escape stops it", async () => {
  const controls = await renderQuickSettings(laptop);

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Restart…"));
  await expectGone("Lock");
  expect(
    await screen.findByText("The system will restart automatically in 60 seconds"),
  ).toBeVisible();
  expect(await button("Cancel")).toHaveFocus();
  await userEvent.click(await button("Cancel"));
  await expectGone("Cancel");

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Power Off…"));
  expect(
    await screen.findByText("The system will power off automatically in 60 seconds"),
  ).toBeVisible();
  // Aimed at the dialog, since the panel may still be fading out and take a stray key.
  await userEvent.keyboard(await button("Cancel"), "{Escape}");
  await expectGone("Cancel");

  expect(controls.reboot).not.toHaveBeenCalled();
  expect(controls.powerOff).not.toHaveBeenCalled();
});

test("runs the power action from the dialog's button", async () => {
  const controls = await renderQuickSettings(laptop);

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Log Out…"));
  expect(
    await screen.findByText("You will be logged out automatically in 60 seconds"),
  ).toBeVisible();
  await userEvent.click(await button("Log Out"));

  await expectGone("Cancel");
  await waitFor(() => expect(controls.logout).toHaveBeenCalledOnce());
});

test("reads the brightness again each time the panel opens", async () => {
  const controls = await renderQuickSettings(laptop);
  const brightness = () => screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Brightness" });

  await openPanel();
  expect(await brightness()).toHaveValue(0.5);
  await closePanel();

  controls.setBacklight(0.8);
  await openPanel();
  await waitFor(async () => expect(await brightness()).toHaveValue(0.8));
});

test("asks for a new personal network's password, and leaves enterprise networks to Settings", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();
  await userEvent.click(await button("Wi-Fi menu"));

  expect(await button("Office")).toBeDisabled();
  expect(screen.getByText("Needs Settings")).toBeVisible();
  expect(await button("Neighbour")).toBeEnabled();

  await userEvent.click(await button("Neighbour"));
  await expectGone("Lock");
  expect(await screen.findByText("Enter password for Neighbour")).toBeVisible();
  expect(controls.connectWifi).not.toHaveBeenCalled();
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
async function tilePill(name: string) {
  return (await button(name)).getParent();
}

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

test("ends every slider's track on one line, with or without a picker arrow", async () => {
  await renderQuickSettings({ ...laptop, audio: { ...laptop.audio, inputs: [internalMic] } });
  await openPanel();

  const volume = await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" });
  const panel = volume.getRoot();
  const trackEnd = (name: string) => {
    const slider = screen.getByRole(Gtk.AccessibleRole.SLIDER, { name });
    const [, bounds] = panel === null ? [] : slider.computeBounds(panel);
    return bounds === undefined ? null : bounds.getX() + bounds.getWidth();
  };

  expect(await button("Sound Output")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Sound Input" })).toBeNull();
  await waitFor(() => {
    const volumeEnd = trackEnd("Volume");
    expect(volumeEnd).toBeGreaterThan(0);
    expect(trackEnd("Microphone")).toBe(volumeEnd);
    expect(trackEnd("Brightness")).toBe(volumeEnd);
  });
});

test("controls the microphone and picks the default input", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  const microphone = await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Microphone" });
  expect(microphone).toHaveValue(0.7);
  await userEvent.slide(microphone, 0.25);
  await userEvent.click(await button("Mute Microphone"));

  await userEvent.click(await button("Sound Input"));
  await userEvent.click(await button("Headset Microphone"));

  await waitFor(() => {
    expect(controls.setMicVolume).toHaveBeenCalledExactlyOnceWith(0.25);
    expect(controls.toggleMicMute).toHaveBeenCalledOnce();
    expect(controls.setDefaultInput).toHaveBeenCalledExactlyOnceWith(headsetMic.id);
  });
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

test("turns the keyboard backlight off, and sets it in the keyboard's steps", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  expect(await screen.findByText("33%")).toBeVisible();
  await userEvent.click(await button("Keyboard"));
  await waitFor(() => expect(controls.setKeyboardBacklight).toHaveBeenCalledExactlyOnceWith(0));
  await waitFor(async () => expect(await tilePill("Keyboard")).not.toHaveClass("active"));

  await userEvent.click(await button("Keyboard menu"));
  const slider = await screen.findByRole(Gtk.AccessibleRole.SLIDER, {
    name: "Keyboard Brightness",
  });
  expect(slider).toHaveValue(0);

  // 0.6 of 3 steps snaps to the second, which the slider holds while UPower has yet to report it.
  controls.keyboardBacklightReport.closeUnsafe();
  await userEvent.slide(slider, 0.6);
  await waitFor(() => expect(controls.setKeyboardBacklight).toHaveBeenLastCalledWith(2 / 3));
  expect(await screen.findByText("67%")).toBeVisible();
  expect(slider).toHaveValue(2 / 3);
  expect(await tilePill("Keyboard")).not.toHaveClass("active");

  // Then follows the reported level, which the tile now shows too.
  controls.keyboardBacklightReport.openUnsafe();
  await waitFor(async () => expect(await tilePill("Keyboard")).toHaveClass("active"));
  expect(screen.getAllByText("67%")).toHaveLength(2);
  expect(slider).toHaveValue(2 / 3);

  // An arrow key moves a whole step.
  slider.grabFocus();
  await userEvent.keyboard("{ArrowRight}");
  await waitFor(() => expect(controls.setKeyboardBacklight).toHaveBeenLastCalledWith(1));
  await waitFor(() => expect(slider).toHaveValue(1));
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
