import * as GLib from "@gtkx/gi/glib";
import * as NM from "@gtkx/gi/nm";
import { Cause, Context, Effect, Layer, Schedule, Schema, Stream } from "effect";
import {
  accessPointSecured,
  type ConnectionStatus,
  isVpn,
  type NetworkState,
  type PrimaryConnection,
  savedWifiConnections,
  ssidText,
  unavailableState,
  type VpnConnection,
  watchState,
  type WifiNetwork,
  type WiredNetwork,
  wifiDevice,
  wiredDevice,
} from "./state.ts";

export type {
  ConnectionStatus,
  NetworkState,
  PrimaryConnection,
  VpnConnection,
  WifiNetwork,
  WiredNetwork,
};

/** NetworkManager refused a change, or isn't running. */
export class NetworkCallFailed extends Schema.TaggedError<
  NetworkCallFailed,
  { readonly brand: unique symbol }
>()("NetworkCallFailed", {
  message: Schema.String,
}) {}

/** Joining a new secured network needs credentials, which Settings asks for. */
export class WifiCredentialsRequired extends Schema.TaggedError<
  WifiCredentialsRequired,
  { readonly brand: unique symbol }
>()("WifiCredentialsRequired", {
  ssid: Schema.String,
}) {}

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
>()("hydatos-shell/Network") {
  static readonly layer = Layer.effect(
    Network,
    Effect.gen(function* () {
      // Connects on first use and only once, so waiting for NetworkManager never holds up the
      // shared runtime. A brief retry avoids a startup race leaving networking unavailable.
      const getClient = yield* Effect.cached(
        Effect.tryPromise(() => NM.Client.newAsync(null)).pipe(
          Effect.timeout("5 seconds"),
          Effect.retry({ times: 2, schedule: Schedule.spaced("1 second") }),
          Effect.catch((error) =>
            Effect.logWarning("NetworkManager is unavailable", Cause.fail(error)).pipe(
              Effect.as(null),
            ),
          ),
          // A GTKX binding that throws is a defect, which would otherwise stay cached.
          Effect.catchDefect((defect) =>
            Effect.logWarning("NetworkManager is unavailable", Cause.die(defect)).pipe(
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

          const accessPoint = device
            .getAccessPoints()
            .filter((candidate) => ssidText(candidate.getSsid()) === ssid)
            .toSorted((a, b) => b.getStrength() - a.getStrength())[0];

          if (accessPoint === undefined) {
            return yield* new NetworkCallFailed({ message: `${ssid} isn't in range` });
          }

          if (accessPointSecured(accessPoint)) {
            return yield* new WifiCredentialsRequired({ ssid });
          }

          // NetworkManager fills in a new connection for an open network from the access point.
          yield* networkCall(() =>
            client.addAndActivateConnectionAsync(null, device, accessPoint.getPath()),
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
  return Effect.tryPromise({
    try: call,
    catch: (error) =>
      new NetworkCallFailed({ message: error instanceof Error ? error.message : String(error) }),
  }).pipe(Effect.asVoid);
}
