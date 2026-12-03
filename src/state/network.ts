import { Cause, Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import {
  type ConnectionStatus,
  Network,
  type NetworkCallFailed,
  type NetworkState,
  type PrimaryConnection,
  type VpnConnection,
  type WifiNetwork,
  type WifiSecurity,
  type WiredNetwork,
} from "../services/network/network.ts";
import { shellRuntime } from "./runtime.ts";

export type {
  ConnectionStatus,
  NetworkState,
  PrimaryConnection,
  VpnConnection,
  WifiNetwork,
  WifiSecurity,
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
 * Joins the Wi-Fi network named `ssid`, through its saved connection or as an open network. A new
 * personal network goes through `openWifiPasswordPrompt` instead, and an enterprise network needs
 * Settings, so asking to join either here only goes to the journal.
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

/** The Wi-Fi network the password dialog asks to join, while it's open. */
export type WifiPasswordPrompt = {
  readonly ssid: string;
  /** Whether a password was sent and NetworkManager is still connecting. */
  readonly connecting: boolean;
  /** Why the last password didn't connect, for asking again. */
  readonly error: string | null;
};

/** The open Wi-Fi password dialog's network, or null while it's closed. */
export const wifiPasswordPrompt = Atom.make<WifiPasswordPrompt | null>(null).pipe(Atom.keepAlive);

/**
 * Sends the password to join the prompt's network, closing the dialog once connected, or showing
 * why not for another try. Kept alive so resetting it from cancel or open reaches the running
 * attempt even with nothing subscribed, which forgets the half-made connection.
 */
export const submitWifiPassword = shellRuntime
  .fn(
    Effect.fn("submitWifiPassword")(function* (
      input: { readonly ssid: string; readonly password: string },
      get: Atom.FnContext,
    ) {
      const { ssid } = input;
      const network = yield* Network;
      get.set(wifiPasswordPrompt, { ssid, connecting: true, error: null });

      const error = yield* network.connectWifiWithPassword(ssid, input.password).pipe(
        Effect.as(null),
        Effect.catchTags({
          WifiPasswordRejected: () => Effect.succeed("That password didn't work. Try again."),
          WifiCredentialsRequired: (error) =>
            Effect.logWarning(
              "Joining an enterprise Wi-Fi network needs Settings",
              Cause.fail(error),
            ).pipe(Effect.as(`${ssid} needs Settings to join`)),
          NetworkCallFailed: (error) =>
            Effect.logError("Joining a Wi-Fi network failed", Cause.fail(error)).pipe(
              Effect.as(`Couldn't connect to ${ssid}. Try again.`),
            ),
        }),
      );

      get.set(wifiPasswordPrompt, error === null ? null : { ssid, connecting: false, error });
    }),
  )
  .pipe(Atom.keepAlive);

/** Opens the password dialog to join the new personal Wi-Fi network named `ssid`. */
export const openWifiPasswordPrompt = Atom.writable<undefined, string>(
  () => undefined,
  (ctx, ssid) => {
    ctx.set(submitWifiPassword, Atom.Reset);
    ctx.set(wifiPasswordPrompt, { ssid, connecting: false, error: null });
  },
);

/** Closes the password dialog, stopping any connecting it started. */
export const cancelWifiPasswordPrompt = Atom.writable<undefined, void>(
  () => undefined,
  (ctx) => {
    ctx.set(submitWifiPassword, Atom.Reset);
    ctx.set(wifiPasswordPrompt, null);
  },
);

/** Disconnects the Wi-Fi device from its current network. Failures go to the journal. */
export const disconnectWifi = shellRuntime.fn(
  Effect.fn("disconnectWifi")(function* () {
    const network = yield* Network;
    yield* logFailure(network.disconnectWifi);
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
