import { Cause, Effect, Stream } from "effect";
import {
  type ConnectionStatus,
  Network,
  type NetworkCallFailed,
  type NetworkState,
  type PrimaryConnection,
  type VpnConnection,
  type WifiNetwork,
  type WiredNetwork,
} from "../services/network/network.ts";
import { shellRuntime } from "./runtime.ts";

export type {
  ConnectionStatus,
  NetworkState,
  PrimaryConnection,
  VpnConnection,
  WifiNetwork,
  WiredNetwork,
};

/** Wired, Wi-Fi and VPN networking, updated as it changes. */
export const networkState = shellRuntime.atom(
  Stream.unwrap(Network.useSync((network) => network.changes)),
);

function logFailure(control: Effect.Effect<void, NetworkCallFailed>) {
  return control.pipe(
    Effect.catchTag("NetworkCallFailed", (error) =>
      Effect.logError("Changing the network failed", Cause.fail(error)),
    ),
  );
}

/** Turns Wi-Fi on or off. Failures go to the journal. */
export const setWifiEnabled = shellRuntime.fn(
  Effect.fn("setWifiEnabled")(function* (enabled: boolean) {
    const network = yield* Network;
    yield* logFailure(network.setWifiEnabled(enabled));
  }),
);

/**
 * Joins the Wi-Fi network named `ssid`. A new secured network needs a password, which the
 * settings app will ask for, so until then it only goes to the journal.
 */
export const connectWifi = shellRuntime.fn(
  Effect.fn("connectWifi")(function* (ssid: string) {
    const network = yield* Network;
    yield* logFailure(
      network
        .connectWifi(ssid)
        .pipe(
          Effect.catchTag("WifiCredentialsRequired", (error) =>
            Effect.logWarning(
              "Joining a new secured Wi-Fi network needs Settings",
              Cause.fail(error),
            ),
          ),
        ),
    );
  }),
);

/** Asks for a fresh list of Wi-Fi networks. NetworkManager refusing one too soon is only logged. */
export const requestWifiScan = shellRuntime.fn(
  Effect.fn("requestWifiScan")(function* () {
    const network = yield* Network;
    yield* network.requestScan.pipe(
      Effect.catchTag("NetworkCallFailed", (error) =>
        Effect.logDebug("Wi-Fi scan refused", Cause.fail(error)),
      ),
    );
  }),
);

/** Connects or disconnects the plugged-in Ethernet cable. Failures go to the journal. */
export const setWiredEnabled = shellRuntime.fn(
  Effect.fn("setWiredEnabled")(function* (enabled: boolean) {
    const network = yield* Network;
    yield* logFailure(network.setWiredEnabled(enabled));
  }),
);

/**
 * Connects or disconnects a saved VPN or WireGuard connection. Failures go to the journal. Each
 * call runs to the end, so disconnecting several VPNs at once doesn't cancel all but the last.
 */
export const setVpnActive = shellRuntime.fn(
  Effect.fn("setVpnActive")(function* ({ uuid, active }: { uuid: string; active: boolean }) {
    const network = yield* Network;
    yield* logFailure(network.setVpnActive(uuid, active));
  }),
  { concurrent: true },
);
