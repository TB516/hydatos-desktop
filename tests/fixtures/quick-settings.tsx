// The Quick Settings panel over a made-up machine, shared by its component tests.

import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton } from "@gtkx/jsx/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Latch, Layer, Stream, SubscriptionRef } from "effect";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { Audio } from "../../src/services/audio/audio.ts";
import type { AudioDevice, AudioState } from "../../src/services/audio/audio.ts";
import { Battery } from "../../src/services/battery.ts";
import type { BatteryState, PeripheralBattery } from "../../src/services/battery.ts";
import { Bluetooth } from "../../src/services/bluetooth.ts";
import type { BluetoothState } from "../../src/services/bluetooth.ts";
import { Brightness } from "../../src/services/brightness.ts";
import { DarkStyle } from "../../src/services/dark-style.ts";
import type { DarkStyleState } from "../../src/services/dark-style.ts";
import { KeyboardBacklight } from "../../src/services/keyboard-backlight.ts";
import type { KeyboardBacklightState } from "../../src/services/keyboard-backlight.ts";
import { Logind } from "../../src/services/logind.ts";
import { Network } from "../../src/services/network/network.ts";
import type { NetworkState, VpnConnection } from "../../src/services/network/network.ts";
import { PowerProfiles } from "../../src/services/power-profiles.ts";
import type { PowerProfilesState } from "../../src/services/power-profiles.ts";
import { SessionLock } from "../../src/services/session-lock.ts";
import type { Settings } from "../../src/services/settings/settings.ts";
import { Tailscale } from "../../src/services/tailscale.ts";
import { toggleSpeakerMute } from "../../src/state/audio.ts";
import { shellRuntime } from "../../src/state/runtime.ts";
import { Osd } from "../../src/ui/osd/osd.tsx";
import { WifiPasswordDialog } from "../../src/ui/network/wifi-password-dialog.tsx";
import { PowerDialog } from "../../src/ui/power/power-dialog.tsx";
import { QuickSettings } from "../../src/ui/bar/quick-settings/quick-settings.tsx";
import { defaultSettingsLayer } from "./settings.ts";

/** What the stand-in services report. */
export type Machine = {
  readonly audio: AudioState;
  readonly network: NetworkState;
  readonly bluetooth: BluetoothState;
  readonly battery: BatteryState;
  readonly powerProfiles: PowerProfilesState;
  readonly brightness: number | null;
  readonly keyboardBacklight: KeyboardBacklightState;
  readonly darkStyle: DarkStyleState;
};

export const speakers: AudioDevice = {
  id: 1,
  name: "speakers",
  description: "Speakers",
  volume: 0.5,
  muted: false,
};

export const headphones: AudioDevice = {
  id: 2,
  name: "headphones",
  description: "Headphones",
  volume: 0.3,
  muted: false,
};

export const internalMic: AudioDevice = {
  id: 3,
  name: "internal-mic",
  description: "Internal Microphone",
  volume: 0.7,
  muted: false,
};

export const headsetMic: AudioDevice = {
  id: 4,
  name: "headset-mic",
  description: "Headset Microphone",
  volume: 0.4,
  muted: false,
};

export const homeVpn: VpnConnection = {
  uuid: "home-vpn",
  name: "Home VPN",
  status: "disconnected",
};
export const workVpn: VpnConnection = {
  uuid: "work-vpn",
  name: "Work VPN",
  status: "disconnected",
};

export const mouse: PeripheralBattery = {
  id: "/org/freedesktop/UPower/devices/mouse_mx",
  name: "MX Master 3S",
  kind: "mouse",
  percentage: 18,
  state: "discharging",
  iconName: "battery-caution-symbolic",
};

export const controller: PeripheralBattery = {
  id: "/org/freedesktop/UPower/devices/gaming_input_dualsense",
  name: "DualSense",
  kind: "gaming-input",
  percentage: 92,
  state: "charging",
  iconName: "battery-full-charging-symbolic",
};

// Lowest charge first, as the UPower service sorts them.
export const peripherals: ReadonlyArray<PeripheralBattery> = [mouse, controller];

/** More devices than the header's capsule has room for. */
export const manyPeripherals: ReadonlyArray<PeripheralBattery> = [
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

export const noBattery: BatteryState = {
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
export const desktop: Machine = {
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
export const gamingDesktop: Machine = {
  ...desktop,
  network: { ...desktop.network, vpns: [homeVpn, workVpn] },
  battery: { ...noBattery, peripherals },
  darkStyle: { available: true, enabled: false },
};

export const laptop: Machine = {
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
    timeToEmptySeconds: 3600,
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
// real Wi-Fi, wired networking, VPNs, Bluetooth, the dark style or power. Tailscale is the real
// service, talking to the stand-in tailscaled at `options.tailscaleSocket`, or to no socket at all
// so it reports unavailable, and never to the machine's own tailscaled.
export async function renderQuickSettings(
  machine: Machine,
  options: {
    readonly tailscaleSocket?: string;
    /** The settings service, for tests that turn modules off. */
    readonly settings?: Layer.Layer<Settings>;
  } = {},
) {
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
    options.settings ?? defaultSettingsLayer,
    Tailscale.layerAt(
      options.tailscaleSocket ?? join(tmpdir(), `hydatos-shell-no-tailscaled-${process.pid}.sock`),
    ),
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
        lockedHint: Effect.succeed(false),
        setLockedHint: () => Effect.void,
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
        changes: Stream.make({ phase: "unlocked", monitors: [] }),
        lock: () => Effect.sync(controls.lock),
        lockAndWait: () => Effect.sync(controls.lock),
        unlock: Effect.void,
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

export function button(name: string) {
  return screen.findByRole(Gtk.AccessibleRole.BUTTON, { name });
}

export function openPanel() {
  return userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Quick Settings" }));
}

export async function closePanel() {
  await userEvent.keyboard("{Escape}");
  await expectGone("Lock");
}

/**
 * Clicks where a real pointer over `widget` lands: on the widget, or while it can't take pointer
 * input, like a faded control, on the nearest ancestor that can.
 */
export async function clickOver(widget: Gtk.Widget) {
  let target = widget;

  for (let current: Gtk.Widget | null = widget; current !== null; current = current.getParent()) {
    if (!current.getCanTarget()) {
      target = current.getParent() ?? current;
    }
  }

  await userEvent.click(target);
}

export async function expectGone(name: string) {
  await waitFor(() => expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name })).toBeNull());
}

/** The icon names in the bar button, leaving out the panel. */
export function barIcons(): ReadonlyArray<string> {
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

export async function tilePill(name: string) {
  return (await button(name)).getParent();
}
