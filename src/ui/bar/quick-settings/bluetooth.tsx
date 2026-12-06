import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { GtkLabel } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  bluetoothState,
  setBluetoothDeviceConnected,
  setBluetoothPowered,
} from "../../../state/bluetooth.ts";
import type { BluetoothState } from "../../../state/bluetooth.ts";
import { DrawerMessage, DrawerRow } from "./drawer.tsx";
import type { QuickToggleTile } from "./quick-toggle.tsx";

/**
 * The Bluetooth quick toggle, with paired devices to connect or disconnect in its drawer. Hidden
 * without BlueZ or an adapter.
 */
export function useBluetoothToggle(): QuickToggleTile | null {
  const result = useAtomValue(bluetoothState);
  const setPowered = useAtomSet(setBluetoothPowered);
  const setConnected = useAtomSet(setBluetoothDeviceConnected);

  if (!AsyncResult.isSuccess(result) || !result.value.available) {
    return null;
  }

  const bluetooth = result.value;

  return {
    id: "bluetooth",
    label: "Bluetooth",
    subtitle: connectedSummary(bluetooth),
    iconName: bluetooth.powered ? "bluetooth-active-symbolic" : "bluetooth-disabled-symbolic",
    active: bluetooth.powered,
    onToggle: () => setPowered(!bluetooth.powered),
    drawerTitle: "Bluetooth",
    drawer: (
      <BluetoothDevices
        bluetooth={bluetooth}
        onSetConnected={(path, connected) => setConnected({ path, connected })}
      />
    ),
  };
}

/** The connected device's name, or how many are connected, or null when none are. */
function connectedSummary(bluetooth: BluetoothState): string | null {
  const connected = bluetooth.devices.filter((device) => device.connected);

  if (connected.length === 1) {
    return connected[0]?.name ?? null;
  }

  if (connected.length > 1) {
    return `${connected.length} Connected`;
  }

  return null;
}

function BluetoothDevices(props: {
  bluetooth: BluetoothState;
  onSetConnected: (path: string, connected: boolean) => void;
}) {
  const { bluetooth } = props;

  if (!bluetooth.powered) {
    return <DrawerMessage label="Bluetooth is off" />;
  }

  if (bluetooth.devices.length === 0) {
    return <DrawerMessage label="No paired devices" />;
  }

  return bluetooth.devices.map((device) => (
    <DrawerRow
      key={device.path}
      label={device.name}
      iconName={device.icon === null ? "bluetooth-active-symbolic" : `${device.icon}-symbolic`}
      checked={device.connected}
      trailing={device.battery !== null && <GtkLabel label={`${device.battery}%`} />}
      onClicked={() => props.onSetConnected(device.path, !device.connected)}
    />
  ));
}
