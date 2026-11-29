import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton } from "@gtkx/jsx/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { expect, test, vi } from "vitest";
import { Audio, type AudioDevice, type AudioState } from "../../../services/audio.ts";
import { Battery, type BatteryState } from "../../../services/battery.ts";
import { Bluetooth, type BluetoothState } from "../../../services/bluetooth.ts";
import { Brightness } from "../../../services/brightness.ts";
import { Logind } from "../../../services/logind.ts";
import { Network, type NetworkState } from "../../../services/network.ts";
import { PowerProfiles, type PowerProfilesState } from "../../../services/power-profiles.ts";
import { SessionLock } from "../../../services/session-lock.ts";
import { toggleSpeakerMute } from "../../../state/audio.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { Osd } from "../../osd/osd.tsx";
import { PowerDialog } from "../../power/power-dialog.tsx";
import { QuickSettings } from "./quick-settings.tsx";

/** What the stand-in services report. */
type Machine = {
  readonly audio: AudioState;
  readonly network: NetworkState;
  readonly bluetooth: BluetoothState;
  readonly battery: BatteryState;
  readonly powerProfiles: PowerProfilesState;
  readonly brightness: number | null;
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
};

const laptop: Machine = {
  audio: {
    available: true,
    speaker: speakers,
    outputs: [headphones, speakers],
    microphone: null,
    inputs: [],
    privacy: [],
  },
  network: {
    available: true,
    primary: { type: "wifi", ssid: "Home", strength: 90 },
    wifiAvailable: true,
    wifiEnabled: true,
    wifiHardwareEnabled: true,
    wifiNetworks: [
      { ssid: "Home", strength: 90, secured: true, connected: true, saved: true },
      { ssid: "Cafe", strength: 40, secured: false, connected: false, saved: false },
      { ssid: "Office", strength: 30, secured: true, connected: false, saved: false },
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
    peripherals: [],
  },
  powerProfiles: {
    available: true,
    activeProfile: "balanced",
    profiles: ["power-saver", "balanced", "performance"],
    performanceDegraded: null,
  },
  brightness: 0.5,
};

// Every service is a stand-in. NetworkManager and UPower can't run privately in the local tier,
// and the other services' own tests cover talking to their daemons, so these report a made-up
// machine and record which controls the panel calls. They also keep a test from ever toggling
// real Wi-Fi, Bluetooth or power.
async function renderQuickSettings(machine: Machine) {
  // The backlight, which the brightness keys or another program may also change.
  let backlight = machine.brightness;

  const controls = {
    setVolume: vi.fn((_volume: number) => Effect.succeed(null)),
    setDefaultOutput: vi.fn((_id: number) => Effect.void),
    setWifiEnabled: vi.fn((_enabled: boolean) => Effect.void),
    connectWifi: vi.fn((_ssid: string) => Effect.void),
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
  };

  const services = Layer.mergeAll(
    Layer.succeed(
      Audio,
      Audio.of({
        changes: Stream.make(machine.audio),
        setVolume: controls.setVolume,
        stepVolume: () => Effect.succeed(machine.audio.speaker),
        toggleMute: Effect.succeed(machine.audio.speaker),
        toggleMicMute: Effect.succeed(null),
        setMicVolume: () => Effect.succeed(null),
        setDefaultOutput: controls.setDefaultOutput,
        setDefaultInput: () => Effect.void,
      }),
    ),
    Layer.succeed(
      Network,
      Network.of({
        changes: Stream.make(machine.network),
        setWifiEnabled: controls.setWifiEnabled,
        connectWifi: controls.connectWifi,
        disconnectWifi: Effect.void,
        requestScan: Effect.void,
        setWiredEnabled: () => Effect.void,
        setVpnActive: () => Effect.void,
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
    Layer.succeed(Battery, Battery.of({ changes: Stream.make(machine.battery) })),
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

async function expectGone(name: string) {
  await waitFor(() => expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name })).toBeNull());
}

test("hides the controls for hardware and services the machine doesn't have", async () => {
  await renderQuickSettings(desktop);
  await openPanel();

  const volume = await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" });
  expect(volume).toHaveValue(0.5);
  expect(await button("Lock")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Power" })).toBeVisible();

  expect(screen.queryByRole(Gtk.AccessibleRole.SLIDER, { name: "Brightness" })).toBeNull();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Sound Output" })).toBeNull();
  for (const tile of ["Wi-Fi", "Bluetooth", "Power Mode"]) {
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

  await userEvent.click(await button("Bluetooth menu"));
  expect(await button("Headset")).toBeVisible();
  await expectGone("Cafe");

  await userEvent.click(await button("Bluetooth menu"));
  await expectGone("Headset");

  await userEvent.click(await button("Wi-Fi menu"));
  expect(await button("Cafe")).toBeVisible();
  await closePanel();
  await openPanel();
  expect(await button("Wi-Fi menu")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Cafe" })).toBeNull();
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

  await userEvent.click(await button("Bluetooth menu"));
  await userEvent.click(await button("Headset"));

  await userEvent.click(await button("Power Mode"));
  await userEvent.click(await button("Performance"));

  await userEvent.click(await button("Sound Output"));
  await userEvent.click(await button("Headphones"));

  await waitFor(() => {
    expect(controls.setWifiEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(controls.setBluetoothPowered).toHaveBeenCalledExactlyOnceWith(false);
    expect(controls.setVolume).toHaveBeenCalledExactlyOnceWith(0.25);
    expect(controls.setBrightness).toHaveBeenCalledExactlyOnceWith(0.75);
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
  await userEvent.keyboard("{Escape}");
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

test("leaves new secured Wi-Fi networks to Settings", async () => {
  await renderQuickSettings(laptop);
  await openPanel();
  await userEvent.click(await button("Wi-Fi menu"));

  expect(await button("Office")).toBeDisabled();
  expect(screen.getByText("Needs Settings")).toBeVisible();
  expect(await button("Cafe")).toBeEnabled();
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
