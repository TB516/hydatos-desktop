import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkSeparator } from "@gtkx/jsx/gtk";
import { Fragment } from "react";
import type { BatteryState } from "../../../state/battery.ts";
import { theme } from "../../theme.ts";
import { FittedLabel } from "../../components/fitted-label.tsx";
import { drawerItem } from "./drawer.tsx";

/** One battery the panel shows: the machine's own, or a connected device's. */
type BatteryDevice = {
  readonly id: string;
  readonly name: string;
  /** The icon in the header's capsule: the charge for the machine's own, the device otherwise. */
  readonly capsuleIconName: string;
  /** The device's icon in the Batteries drawer. */
  readonly iconName: string;
  readonly percentage: number;
  readonly charging: boolean;
  readonly low: boolean;
  /** A short note under the name in the drawer, or null when there's nothing worth saying. */
  readonly subtitle: string | null;
};

// How many batteries the capsule fits beside Lock and Power. The rest are counted as "+N".
const CAPSULE_DEVICES = 3;

const capsule = css`
  padding: 0 12px;
  font-weight: normal;
`;

// GNOME's thin rule between the capsule's batteries.
const divider = css`
  min-width: 1px;
  min-height: 14px;
  background-color: alpha(${theme.cardFg}, 0.14);
`;

const subtitle = css`
  font-size: 0.9em;
  color: ${theme.dimFg};
`;

// Adwaita's own warning and success colors, on the icon and text only. They come after the dim
// subtitle, so they win over it.
const lowTint = css`
  color: var(--warning-color);
`;

const chargingTint = css`
  color: var(--success-color);
`;

const lowRow = css`
  background-color: alpha(var(--warning-color), 0.08);
`;

/**
 * The machine's own battery first, then connected devices' lowest first, as UPower's service
 * sorts them, so a device running low is never left out of the capsule.
 */
export function batteryDevices(battery: BatteryState | null): ReadonlyArray<BatteryDevice> {
  if (battery === null) {
    return [];
  }

  const peripherals = battery.peripherals.map((peripheral): BatteryDevice => {
    const charging = peripheral.state === "charging";
    const low = isLow(peripheral.percentage, charging);
    const iconName = peripheralIcons.get(peripheral.kind) ?? peripheral.iconName;

    return {
      id: peripheral.id,
      name: peripheral.name,
      capsuleIconName: iconName,
      iconName,
      percentage: peripheral.percentage,
      charging,
      low,
      subtitle: stateNote(peripheral.state, low),
    };
  });

  if (!battery.present) {
    return peripherals;
  }

  const charging = battery.state === "charging";
  const low = isLow(battery.percentage, charging);

  return [
    {
      id: "laptop",
      name: "Laptop Battery",
      capsuleIconName: battery.iconName,
      iconName: "computer-symbolic",
      percentage: battery.percentage,
      charging,
      low,
      subtitle: estimateNote(battery) ?? stateNote(battery.state, low),
    },
    ...peripherals,
  ];
}

function isLow(percentage: number, charging: boolean): boolean {
  return percentage <= 20 && !charging;
}

// Device icons for UPower's kinds, which say more than the battery level the percentage shows
// anyway.
const peripheralIcons = new Map([
  ["headphones", "audio-headphones-symbolic"],
  ["headset", "audio-headset-symbolic"],
  ["mouse", "input-mouse-symbolic"],
  ["keyboard", "input-keyboard-symbolic"],
  ["gaming-input", "input-gaming-symbolic"],
  ["tablet", "input-tablet-symbolic"],
  ["phone", "phone-symbolic"],
]);

/** UPower's estimate of how long the battery lasts or takes to fill, when it has one. */
function estimateNote(battery: BatteryState): string | null {
  if (battery.state === "discharging" && battery.timeToEmptySeconds !== null) {
    return `${formatDuration(battery.timeToEmptySeconds)} remaining`;
  }

  if (battery.state === "charging" && battery.timeToFullSeconds !== null) {
    return `${formatDuration(battery.timeToFullSeconds)} until full`;
  }

  return null;
}

/** The charge state, when it's worth a note. Plain discharging isn't. */
function stateNote(state: BatteryState["state"], low: boolean): string | null {
  if (state === "charging") {
    return "Charging";
  }

  if (low) {
    return "Low battery";
  }

  if (state === "fully-charged") {
    return "Fully charged";
  }

  return null;
}

const durationFormat = new Intl.DurationFormat(undefined, { style: "long" });

// Says at least "1 minute", since the format drops zero units and would leave nothing.
function formatDuration(seconds: number): string {
  const wholeMinutes = Math.max(1, Math.floor(seconds / 60));

  return durationFormat.format({
    hours: Math.floor(wholeMinutes / 60),
    minutes: wholeMinutes % 60,
  });
}

function tint(device: BatteryDevice): string | false {
  return (device.low && lowTint) || (device.charging && chargingTint);
}

/**
 * The header's battery capsule: the first few batteries in one pill, split by thin rules, with
 * how many more there are. It opens the Batteries drawer. `cssClasses` style it like the header's
 * other buttons.
 */
export function BatteryCapsule(props: {
  devices: ReadonlyArray<BatteryDevice>;
  cssClasses: Array<string>;
  onClicked: () => void;
}) {
  const shown = props.devices.slice(0, CAPSULE_DEVICES);
  const more = props.devices.length - shown.length;
  // Says what the capsule shows, like "Batteries: Laptop Battery 64%, MX Master 3S 18%, +3 more".
  const summary = shown.map((device) => `${device.name} ${device.percentage}%`);

  if (more > 0) {
    summary.push(`+${more} more`);
  }

  return (
    <GtkButton
      hexpand
      halign={Gtk.Align.START}
      tooltipText="Batteries"
      accessibleLabel={`Batteries: ${summary.join(", ")}`}
      cssClasses={["hydatos-battery-capsule", capsule, ...props.cssClasses]}
      onClicked={props.onClicked}
    >
      <GtkBox spacing={6}>
        {shown.map((device, index) => (
          <Fragment key={device.id}>
            {index > 0 && <Divider />}
            <GtkBox
              spacing={4}
              cssClasses={cx(
                "hydatos-battery",
                device.low && "low",
                device.charging && "charging",
                tint(device),
              )}
            >
              <GtkImage iconName={device.capsuleIconName} />
              <GtkLabel label={`${device.percentage}%`} cssClasses={["numeric"]} />
            </GtkBox>
          </Fragment>
        ))}
        {more > 0 && (
          <>
            <Divider />
            <GtkLabel label={`+${more}`} cssClasses={["numeric"]} />
          </>
        )}
      </GtkBox>
    </GtkButton>
  );
}

function Divider() {
  return (
    <GtkSeparator
      orientation={Gtk.Orientation.VERTICAL}
      valign={Gtk.Align.CENTER}
      cssClasses={[divider]}
    />
  );
}

/** The Batteries drawer's rows: every battery, with a note on its charge where there's one. */
export function BatteryRows(props: { devices: ReadonlyArray<BatteryDevice> }) {
  return props.devices.map((device) => (
    <GtkBox
      key={device.id}
      spacing={10}
      cssClasses={cx(
        "hydatos-battery-row",
        drawerItem,
        device.low && "low",
        device.low && lowRow,
        device.charging && "charging",
      )}
    >
      <GtkImage iconName={device.iconName} />
      <GtkBox orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} hexpand>
        <FittedLabel label={device.name} />
        {device.subtitle !== null && (
          <FittedLabel label={device.subtitle} cssClasses={cx(subtitle, tint(device))} />
        )}
      </GtkBox>
      <GtkLabel label={`${device.percentage}%`} cssClasses={cx("numeric", tint(device))} />
    </GtkBox>
  ));
}
