import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import { GtkImage, GtkLabel } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  connectWifi,
  disconnectWifi,
  networkState,
  openWifiPasswordPrompt,
  requestWifiScan,
  setVpnActive,
  setWifiEnabled,
  setWiredEnabled,
} from "../../../state/network.ts";
import type { NetworkState, VpnConnection } from "../../../state/network.ts";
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

/**
 * The bar's network icon, shared by Wi-Fi and the wired network, or null while NetworkManager
 * isn't running. A connected network shows first, the wired one ahead of Wi-Fi, then a plugged-in
 * cable, then Wi-Fi being off or not joined. A VPN routing traffic shows the network under it.
 */
export function networkIconName(network: NetworkState): string | null {
  if (!network.available) {
    return null;
  }

  if (network.primary.type === "ethernet" || network.wired?.status === "connected") {
    return "network-wired-symbolic";
  }

  if (network.primary.type === "wifi") {
    return wifiSignalIconName(network.primary.strength);
  }

  const connectedWifi = network.wifiNetworks.find((wifi) => wifi.connected);

  if (connectedWifi !== undefined) {
    return wifiSignalIconName(connectedWifi.strength);
  }

  if (network.wired?.status === "connecting") {
    return "network-wired-acquiring-symbolic";
  }

  if (network.wired !== null || !network.wifiAvailable) {
    return "network-wired-disconnected-symbolic";
  }

  return network.wifiEnabled
    ? "network-wireless-offline-symbolic"
    : "network-wireless-disabled-symbolic";
}

/**
 * The Wi-Fi quick toggle, with networks in range in its drawer. Picking a new personal network
 * closes the panel with `onClosePanel` and asks for its password. Hidden without a Wi-Fi device.
 */
export function useWifiToggle(onClosePanel: () => void): QuickToggleTile | null {
  const result = useAtomValue(networkState);
  const setEnabled = useAtomSet(setWifiEnabled);
  const connect = useAtomSet(connectWifi);
  const disconnect = useAtomSet(disconnectWifi);
  const askPassword = useAtomSet(openWifiPasswordPrompt);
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
    drawer: (
      <WifiNetworks
        network={network}
        onConnect={connect}
        onDisconnect={() => disconnect()}
        onAskPassword={(ssid) => {
          onClosePanel();
          askPassword(ssid);
        }}
      />
    ),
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

/**
 * The wired network quick toggle, which connects or disconnects the plugged-in cable. Hidden
 * while no cable is plugged in.
 */
export function useWiredToggle(): QuickToggleTile | null {
  const result = useAtomValue(networkState);
  const setEnabled = useAtomSet(setWiredEnabled);

  if (!AsyncResult.isSuccess(result) || !result.value.available) {
    return null;
  }

  const { wired } = result.value;

  if (wired === null) {
    return null;
  }

  const disconnected = wired.status === "disconnected";

  return {
    id: "wired",
    label: "Wired",
    subtitle: wired.name === "Wired" ? null : wired.name,
    iconName: disconnected ? "network-wired-disconnected-symbolic" : "network-wired-symbolic",
    active: !disconnected,
    onToggle: () => setEnabled(disconnected),
  };
}

/**
 * The VPN quick toggle. With one saved VPN, the whole pill connects or disconnects it. With
 * more, the pill disconnects the ones in use, or opens the drawer to pick one when none are.
 * Hidden without saved VPNs.
 */
export function useVpnToggle(): QuickToggleTile | null {
  const result = useAtomValue(networkState);
  const setActive = useAtomSet(setVpnActive);

  if (!AsyncResult.isSuccess(result) || !result.value.available) {
    return null;
  }

  const { vpns } = result.value;
  const [firstVpn] = vpns;

  if (firstVpn === undefined) {
    return null;
  }

  const inUse = vpns.filter((vpn) => vpn.status !== "disconnected");

  const tile = {
    id: "vpn",
    label: "VPN",
    subtitle: vpnSummary(vpns, inUse),
    iconName: vpnIconName(inUse),
    active: inUse.length > 0,
  };

  if (vpns.length === 1) {
    return {
      ...tile,
      onToggle: () =>
        setActive({ uuid: firstVpn.uuid, active: firstVpn.status === "disconnected" }),
    };
  }

  const disconnectInUse = () => {
    for (const vpn of inUse) {
      setActive({ uuid: vpn.uuid, active: false });
    }
  };

  return {
    ...tile,
    onToggle: inUse.length > 0 ? disconnectInUse : null,
    drawerTitle: "VPN",
    drawer: vpns.map((vpn) => (
      <DrawerRow
        key={vpn.uuid}
        label={vpn.name}
        iconName={vpnIconName([vpn])}
        checked={vpn.status !== "disconnected"}
        onClicked={() => setActive({ uuid: vpn.uuid, active: vpn.status === "disconnected" })}
      />
    )),
  };
}

/** The VPN in use, or how many are, or the lone saved VPN's name while it's off. */
function vpnSummary(
  vpns: ReadonlyArray<VpnConnection>,
  inUse: ReadonlyArray<VpnConnection>,
): string | null {
  const [first] = inUse;

  if (inUse.length > 1) {
    return `${inUse.length} Active`;
  }

  if (first !== undefined) {
    return first.name;
  }

  if (vpns.length === 1) {
    return vpns[0]?.name ?? null;
  }

  return null;
}

/** GNOME's VPN icon for any VPN in `vpns` being connected, or else connecting, or neither. */
function vpnIconName(vpns: ReadonlyArray<VpnConnection>): string {
  if (vpns.some((vpn) => vpn.status === "connected")) {
    return "network-vpn-symbolic";
  }

  if (vpns.some((vpn) => vpn.status !== "disconnected")) {
    return "network-vpn-acquiring-symbolic";
  }

  return "network-vpn-disabled-symbolic";
}

function WifiNetworks(props: {
  network: NetworkState;
  onConnect: (ssid: string) => void;
  onDisconnect: () => void;
  onAskPassword: (ssid: string) => void;
}) {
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
    const isNew = !wifi.saved && !wifi.connected;
    // Joining a new enterprise network takes credentials only the settings app will ask for.
    const needsSettings = isNew && wifi.security === "enterprise";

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
            wifi.security !== "none" && <GtkImage iconName="network-wireless-encrypted-symbolic" />
          )
        }
        onClicked={() => {
          if (wifi.connected) {
            props.onDisconnect();
            return;
          }

          if (isNew && wifi.security === "psk") {
            props.onAskPassword(wifi.ssid);
            return;
          }

          props.onConnect(wifi.ssid);
        }}
      />
    );
  });
}
