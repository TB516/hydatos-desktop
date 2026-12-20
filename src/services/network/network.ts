import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as NM from "@gtkx/gi/nm";
import { Cause, Context, Effect, Layer, Queue, Schedule, Schema, Stream } from "effect";
import {
  accessPointSecurity,
  isVpn,
  savedWifiConnections,
  ssidText,
  unavailableState,
  watchState,
  wifiDevice,
  wiredDevice,
} from "./state.ts";
import type {
  ConnectionStatus,
  NetworkState,
  PrimaryConnection,
  VpnConnection,
  WifiNetwork,
  WifiSecurity,
  WiredNetwork,
} from "./state.ts";

export type {
  ConnectionStatus,
  NetworkState,
  PrimaryConnection,
  VpnConnection,
  WifiNetwork,
  WifiSecurity,
  WiredNetwork,
};

/** libnm couldn't connect to NetworkManager. */
class NetworkManagerUnavailable extends Schema.TaggedError<
  NetworkManagerUnavailable,
  { readonly brand: unique symbol }
>()("NetworkManagerUnavailable", {
  cause: Schema.Defect(),
}) {}

/** NetworkManager refused a change, or isn't running. */
export class NetworkCallFailed extends Schema.TaggedError<
  NetworkCallFailed,
  { readonly brand: unique symbol }
>()("NetworkCallFailed", {
  message: Schema.String,
}) {}

/**
 * Joining a new secured network needs credentials: a password, or for an enterprise network, the
 * ones Settings asks for.
 */
export class WifiCredentialsRequired extends Schema.TaggedError<
  WifiCredentialsRequired,
  { readonly brand: unique symbol }
>()("WifiCredentialsRequired", {
  ssid: Schema.String,
}) {}

/**
 * The network turned the password down, or it can't be a WPA password, so asking again may help.
 * The connection that tried it is forgotten.
 */
export class WifiPasswordRejected extends Schema.TaggedError<
  WifiPasswordRejected,
  { readonly brand: unique symbol }
>()("WifiPasswordRejected", {
  ssid: Schema.String,
}) {}

// Long enough for NetworkManager to associate, authenticate and get an address over DHCP, which
// it gives up on after 45 seconds by default.
const JOIN_TIMEOUT = "90 seconds";
/** How long a connection that went away waits for the device to say why it failed. */
const DEVICE_REASON_WAIT = "1 second";

/**
 * Wired and Wi-Fi networking from NetworkManager, through libnm. Without NetworkManager the
 * state reports `available: false` and the controls fail, so the service never fails to start.
 * libnm follows NetworkManager restarting on its own.
 */
export class Network extends Context.Service<
  Network,
  {
    /** The current network state, then the new state after every change. */
    readonly changes: Stream.Stream<NetworkState>;
    /** Turns Wi-Fi on or off. */
    readonly setWifiEnabled: (enabled: boolean) => Effect.Effect<void, NetworkCallFailed>;
    /**
     * Joins the Wi-Fi network named `ssid`, through its saved connection, or as a new open
     * network. A new secured network fails with `WifiCredentialsRequired`.
     */
    readonly connectWifi: (
      ssid: string,
    ) => Effect.Effect<void, NetworkCallFailed | WifiCredentialsRequired>;
    /**
     * Joins the new personal Wi-Fi network named `ssid` with `password`, saving the connection,
     * and waits until it's connected. When the network turns the password down, connecting fails
     * or this is interrupted, the new connection is forgotten again. An enterprise network fails
     * with `WifiCredentialsRequired`.
     */
    readonly connectWifiWithPassword: (
      ssid: string,
      password: string,
    ) => Effect.Effect<void, NetworkCallFailed | WifiCredentialsRequired | WifiPasswordRejected>;
    /** Disconnects the Wi-Fi device from its network. */
    readonly disconnectWifi: Effect.Effect<void, NetworkCallFailed>;
    /** Asks the Wi-Fi device to look for networks. NetworkManager may refuse one too soon after another. */
    readonly requestScan: Effect.Effect<void, NetworkCallFailed>;
    /**
     * Connects the plugged-in Ethernet device through its best saved connection, or disconnects
     * it, which keeps it from connecting again on its own until it's turned back on.
     */
    readonly setWiredEnabled: (enabled: boolean) => Effect.Effect<void, NetworkCallFailed>;
    /** Connects or disconnects the saved VPN or WireGuard connection with id `uuid`. */
    readonly setVpnActive: (
      uuid: string,
      active: boolean,
    ) => Effect.Effect<void, NetworkCallFailed>;
  }
>()("hydatos-desktop/services/network/network") {
  static readonly layer = Layer.effect(
    Network,
    Effect.gen(function* () {
      // Connects on first use and only once, so waiting for NetworkManager never holds up the
      // shared runtime. A brief retry avoids a startup race leaving networking unavailable.
      const getClient = yield* Effect.cached(
        Effect.tryPromise({
          try: () => NM.Client.newAsync(null),
          catch: (cause) => new NetworkManagerUnavailable({ cause }),
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.retry({ times: 2, schedule: Schedule.spaced("1 second") }),
          Effect.catch((error) =>
            Effect.logWarning("NetworkManager is unavailable", Cause.fail(error)).pipe(
              Effect.as(null),
            ),
          ),
        ),
      );

      const requireClient = getClient.pipe(
        Effect.filterOrFail(
          (client): client is NM.Client => client !== null && client.getNmRunning(),
          () => new NetworkCallFailed({ message: "NetworkManager isn't running" }),
        ),
      );

      const requireWifiDevice = Effect.gen(function* () {
        const client = yield* requireClient;
        const device = wifiDevice(client);

        if (device === null) {
          return yield* new NetworkCallFailed({ message: "There's no Wi-Fi device" });
        }

        return { client, device };
      });

      return Network.of({
        changes: Stream.unwrap(
          Effect.map(getClient, (client) => {
            if (client === null) {
              return Stream.succeed(unavailableState);
            }

            return watchState(client).pipe(Stream.changes);
          }),
        ),

        setWifiEnabled: Effect.fn("Network.setWifiEnabled")(function* (enabled: boolean) {
          const client = yield* requireClient;

          // `Client.wirelessSetEnabled` is deprecated in favour of setting the property.
          yield* networkCall(() =>
            client.dbusSetProperty(
              NM.DBUS_PATH,
              NM.DBUS_INTERFACE,
              "WirelessEnabled",
              new GLib.Variant("b", enabled),
              -1,
              null,
            ),
          );
        }),

        connectWifi: Effect.fn("Network.connectWifi")(function* (ssid: string) {
          const { client, device } = yield* requireWifiDevice;
          const saved = savedWifiConnections(client, device).find(
            (connection) => connection.ssid === ssid,
          );

          if (saved !== undefined) {
            yield* networkCall(() =>
              client.activateConnectionAsync(saved.connection, device, null),
            );
            return;
          }

          const accessPoint = yield* strongestAccessPoint(device, ssid);

          if (accessPointSecurity(accessPoint) !== "none") {
            return yield* new WifiCredentialsRequired({ ssid });
          }

          // NetworkManager fills in a new connection for an open network from the access point.
          yield* networkCall(() =>
            client.addAndActivateConnectionAsync(null, device, accessPoint.getPath()),
          );
        }),

        connectWifiWithPassword: Effect.fn("Network.connectWifiWithPassword")(function* (
          ssid: string,
          password: string,
        ) {
          const { client, device } = yield* requireWifiDevice;
          const accessPoint = yield* strongestAccessPoint(device, ssid);
          const security = accessPointSecurity(accessPoint);

          if (security === "enterprise") {
            return yield* new WifiCredentialsRequired({ ssid });
          }

          if (security === "none") {
            return yield* new NetworkCallFailed({ message: `${ssid} doesn't take a password` });
          }

          const keyMgmt = passwordKeyMgmt(accessPoint);

          if (keyMgmt === "wpa-psk" && !NM.utilsWpaPskValid(password)) {
            return yield* new WifiPasswordRejected({ ssid });
          }

          const uuid = NM.utilsUuidGenerate();
          const connectionSetting = new NM.SettingConnection({
            id: ssid,
            uuid,
            type: NM.SETTING_WIRELESS_SETTING_NAME,
          });
          // Save for the current user when system-wide saves aren't already permitted, matching
          // nm-applet so NetworkManager doesn't open an admin polkit prompt on top of our dialog.
          if (
            client.getPermissionResult(NM.ClientPermission.SETTINGS_MODIFY_SYSTEM) !==
            NM.ClientPermissionResult.YES
          ) {
            connectionSetting.addPermission("user", GLib.getUserName(), null);
          }

          const connection = NM.SimpleConnection.new();
          connection.addSetting(connectionSetting);
          connection.addSetting(
            new NM.SettingWireless({ ssid: accessPoint.getSsid(), mode: "infrastructure" }),
          );
          connection.addSetting(new NM.SettingWirelessSecurity({ keyMgmt, psk: password }));

          // NetworkManager saves the connection before it starts connecting, so it's added
          // uninterruptibly and forgotten on any failure, including being interrupted while waiting.
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.tryPromise({
              try: () =>
                client.addAndActivateConnectionAsync(connection, device, accessPoint.getPath()),
              catch: callFailed,
            }).pipe(
              Effect.flatMap((activeConnection) =>
                restore(
                  awaitActivation(device, activeConnection, ssid).pipe(
                    Effect.timeoutOrElse({
                      duration: JOIN_TIMEOUT,
                      orElse: () =>
                        Effect.fail(
                          new NetworkCallFailed({ message: `Joining ${ssid} took too long` }),
                        ),
                    }),
                  ),
                ).pipe(Effect.onError(() => forgetConnection(client, uuid, activeConnection))),
              ),
            ),
          );
        }),

        disconnectWifi: Effect.gen(function* () {
          const { device } = yield* requireWifiDevice;
          yield* networkCall(() => device.disconnectAsync(null));
        }).pipe(Effect.withSpan("Network.disconnectWifi")),

        requestScan: Effect.gen(function* () {
          const { device } = yield* requireWifiDevice;
          yield* networkCall(() => device.requestScanAsync(null));
        }).pipe(Effect.withSpan("Network.requestScan")),

        setWiredEnabled: Effect.fn("Network.setWiredEnabled")(function* (enabled: boolean) {
          const client = yield* requireClient;
          const device = wiredDevice(client);

          if (device === null) {
            return yield* new NetworkCallFailed({ message: "No Ethernet cable is plugged in" });
          }

          const state = device.getState();

          if (enabled) {
            if (state >= NM.DeviceState.PREPARE && state <= NM.DeviceState.ACTIVATED) {
              return;
            }

            // NetworkManager picks the device's best saved connection.
            yield* networkCall(() => client.activateConnectionAsync(null, device, null));
            return;
          }

          if (state <= NM.DeviceState.DISCONNECTED) {
            return;
          }

          yield* networkCall(() => device.disconnectAsync(null));
        }),

        setVpnActive: Effect.fn("Network.setVpnActive")(function* (uuid: string, active: boolean) {
          const client = yield* requireClient;
          const activeConnection = client
            .getActiveConnections()
            .find((candidate) => candidate.getUuid() === uuid);

          if (!active) {
            if (activeConnection !== undefined) {
              yield* networkCall(() => client.deactivateConnectionAsync(activeConnection));
            }

            return;
          }

          if (activeConnection !== undefined) {
            return;
          }

          const connection: NM.RemoteConnection | null = client.getConnectionByUuid(uuid);

          if (connection === null || !isVpn(connection)) {
            return yield* new NetworkCallFailed({ message: `No saved VPN has id ${uuid}` });
          }

          yield* networkCall(() => client.activateConnectionAsync(connection, null, null));
        }),
      });
    }),
  );
}

function networkCall<A>(call: () => Promise<A>): Effect.Effect<void, NetworkCallFailed> {
  return Effect.tryPromise({ try: call, catch: callFailed }).pipe(Effect.asVoid);
}

function callFailed(error: unknown): NetworkCallFailed {
  return new NetworkCallFailed({ message: error instanceof Error ? error.message : String(error) });
}

/** The strongest access point named `ssid`, which NetworkManager connects through. */
function strongestAccessPoint(
  device: NM.DeviceWifi,
  ssid: string,
): Effect.Effect<NM.AccessPoint, NetworkCallFailed> {
  const accessPoint = device
    .getAccessPoints()
    .filter((candidate) => ssidText(candidate.getSsid()) === ssid)
    .toSorted((a, b) => b.getStrength() - a.getStrength())[0];

  if (accessPoint === undefined) {
    return Effect.fail(new NetworkCallFailed({ message: `${ssid} isn't in range` }));
  }

  return Effect.succeed(accessPoint);
}

/**
 * The key management for joining a personal network with a password. libnm doesn't say whether
 * the device can do WPA3's SAE, so WPA2's PSK, which WPA2/WPA3 transition access points also take,
 * is used whenever the access point offers it, and SAE only for WPA3-only ones.
 */
function passwordKeyMgmt(accessPoint: NM.AccessPoint): "wpa-psk" | "sae" {
  const security = accessPoint.getWpaFlags() | accessPoint.getRsnFlags();
  return (security & NM._80211ApSecurityFlags.KEY_MGMT_PSK) !== 0 ? "wpa-psk" : "sae";
}

/** What a new connection did, as far as `awaitActivation` cares. */
type ActivationEvent = "activated" | "rejected" | "failed" | "gone";

/**
 * Waits for a new connection to finish connecting. A connection that gives up fails with
 * `WifiPasswordRejected` when NetworkManager ran out of secrets to try or the supplicant dropped
 * the handshake, which is how a wrong password shows, and with `NetworkCallFailed` otherwise.
 * The device says why it failed, while the active connection often only says it went away, and
 * either can report first, so a connection that went away waits a moment for the device's reason.
 */
const awaitActivation = Effect.fnUntraced(function* (
  device: NM.DeviceWifi,
  activeConnection: NM.ActiveConnection,
  ssid: string,
) {
  const events = yield* Queue.unbounded<ActivationEvent>();
  const onActiveConnectionState = (state: number, reason: number) => {
    const event = activeConnectionEvent(state, reason);

    if (event !== null) {
      Queue.offerUnsafe(events, event);
    }
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => ({
      device: device.connect("state-changed", (newState: number, _old: number, reason: number) => {
        if (newState === NM.DeviceState.FAILED) {
          Queue.offerUnsafe(events, deviceRejectedPassword(reason) ? "rejected" : "failed");
        }
      }),
      activeConnection: activeConnection.connect("state-changed", onActiveConnectionState),
    })),
    (handlerIds) =>
      Effect.sync(() => {
        GObject.signalHandlerDisconnect(device, handlerIds.device);
        GObject.signalHandlerDisconnect(activeConnection, handlerIds.activeConnection);
      }),
  );
  // It may have finished before the handlers were connected.
  onActiveConnectionState(activeConnection.getState(), activeConnection.getStateReason());

  const nextOutcome = Effect.gen(function* () {
    let event = yield* Queue.take(events);

    while (event === "gone") {
      event = yield* Queue.take(events);
    }

    return event;
  });
  let event = yield* Queue.take(events);

  if (event === "gone") {
    // Give the device's `FAILED` signal a moment to arrive with a password reason; otherwise
    // fail as a general connection error.
    event = yield* nextOutcome.pipe(
      Effect.timeoutOrElse({
        duration: DEVICE_REASON_WAIT,
        orElse: () => Effect.succeed("failed" as const),
      }),
    );
  }

  if (event === "rejected") {
    return yield* new WifiPasswordRejected({ ssid });
  }

  if (event === "failed") {
    return yield* new NetworkCallFailed({ message: `Couldn't connect to ${ssid}` });
  }
}, Effect.scoped);

function activeConnectionEvent(state: number, reason: number): ActivationEvent | null {
  if (state === NM.ActiveConnectionState.ACTIVATED) {
    return "activated";
  }

  if (state !== NM.ActiveConnectionState.DEACTIVATED) {
    return null;
  }

  if (
    reason === NM.ActiveConnectionStateReason.NO_SECRETS ||
    reason === NM.ActiveConnectionStateReason.LOGIN_FAILED
  ) {
    return "rejected";
  }

  return "gone";
}

function deviceRejectedPassword(reason: number): boolean {
  return (
    reason === NM.DeviceStateReason.NO_SECRETS ||
    reason === NM.DeviceStateReason.SUPPLICANT_DISCONNECT
  );
}

/** Deletes the saved connection, if NetworkManager still has it. */
function forgetConnection(
  client: NM.Client,
  uuid: string,
  activeConnection: NM.ActiveConnection,
): Effect.Effect<void> {
  return Effect.suspend(() => {
    const connection: NM.RemoteConnection | null =
      activeConnection.getConnection() ?? client.getConnectionByUuid(uuid);

    if (connection === null) {
      return Effect.void;
    }

    return networkCall(() => connection.deleteAsync(null)).pipe(
      Effect.catchTag("NetworkCallFailed", (error) =>
        Effect.logWarning(
          "Couldn't forget a Wi-Fi connection that failed to connect",
          Cause.fail(error),
        ),
      ),
    );
  });
}
