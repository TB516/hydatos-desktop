import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import { GtkImage, GtkLabel } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  connectWifi,
  type NetworkState,
  networkState,
  requestWifiScan,
  setWifiEnabled,
} from "../../../state/network.ts";
import { theme } from "../../theme.ts";
import { DrawerMessage, DrawerRow } from "./drawer.tsx";
import type { QuickToggleTile } from "./quick-toggle.tsx";

const hint = css`
  color: ${theme.dimFg};
  font-size: 0.9em;
`;

/** GNOME's Wi-Fi signal icon for a strength from 0 to 100. */
function wifiSignalIconName(strength: number): string {
  if (strength > 80) {
    return "network-wireless-signal-excellent-symbolic";
  }

  if (strength > 55) {
    return "network-wireless-signal-good-symbolic";
  }

  if (strength > 30) {
    return "network-wireless-signal-ok-symbolic";
  }

  if (strength > 5) {
    return "network-wireless-signal-weak-symbolic";
  }

  return "network-wireless-signal-none-symbolic";
}

/** The bar's network icon for the connection traffic goes through, or null without NetworkManager. */
export function networkIconName(network: NetworkState): string | null {
  if (!network.available) {
    return null;
  }

  switch (network.primary.type) {
    case "wifi":
      return wifiSignalIconName(network.primary.strength);
    case "ethernet":
      return "network-wired-symbolic";
    case "other":
      return "network-transmit-receive-symbolic";
    case "none":
      break;
  }

  if (!network.wifiAvailable) {
    return "network-wired-disconnected-symbolic";
  }

  return network.wifiEnabled
    ? "network-wireless-offline-symbolic"
    : "network-wireless-disabled-symbolic";
}

/** The Wi-Fi quick toggle, with networks in range in its drawer. Hidden without a Wi-Fi device. */
export function useWifiToggle(): QuickToggleTile | null {
  const result = useAtomValue(networkState);
  const setEnabled = useAtomSet(setWifiEnabled);
  const connect = useAtomSet(connectWifi);
  const scan = useAtomSet(requestWifiScan);

  if (!AsyncResult.isSuccess(result)) {
    return null;
  }

  const network = result.value;

  if (!network.available || !network.wifiAvailable) {
    return null;
  }

  const connected = network.wifiNetworks.find((wifi) => wifi.connected);

  return {
    id: "wifi",
    label: "Wi-Fi",
    subtitle: connected?.ssid ?? null,
    iconName: wifiIconName(network.wifiEnabled, connected?.strength),
    active: network.wifiEnabled,
    onToggle: () => setEnabled(!network.wifiEnabled),
    onExpand: () => scan(),
    drawerTitle: "Wi-Fi",
    drawer: <WifiNetworks network={network} onConnect={connect} />,
  };
}

function wifiIconName(enabled: boolean, connectedStrength: number | undefined): string {
  if (!enabled) {
    return "network-wireless-disabled-symbolic";
  }

  if (connectedStrength === undefined) {
    return "network-wireless-symbolic";
  }

  return wifiSignalIconName(connectedStrength);
}

function WifiNetworks(props: { network: NetworkState; onConnect: (ssid: string) => void }) {
  const { network } = props;

  if (!network.wifiHardwareEnabled) {
    return <DrawerMessage label="Wi-Fi is turned off by a hardware switch" />;
  }

  if (!network.wifiEnabled) {
    return <DrawerMessage label="Wi-Fi is off" />;
  }

  if (network.wifiNetworks.length === 0) {
    return <DrawerMessage label="No networks found" />;
  }

  return network.wifiNetworks.map((wifi) => {
    // Joining a new secured network needs a password, which only the settings app will ask for.
    const needsSettings = wifi.secured && !wifi.saved && !wifi.connected;

    return (
      <DrawerRow
        key={wifi.ssid}
        label={wifi.ssid}
        iconName={wifiSignalIconName(wifi.strength)}
        checked={wifi.connected}
        sensitive={!needsSettings}
        trailing={
          needsSettings ? (
            <GtkLabel label="Needs Settings" cssClasses={[hint]} />
          ) : (
            wifi.secured && <GtkImage iconName="network-wireless-encrypted-symbolic" />
          )
        }
        onClicked={() => {
          if (!wifi.connected) {
            props.onConnect(wifi.ssid);
          }
        }}
      />
    );
  });
}
