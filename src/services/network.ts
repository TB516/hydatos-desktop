import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as NM from "@gtkx/gi/nm";
import { Cause, Context, Effect, Layer, Queue, Schedule, Schema, Stream } from "effect";
import { connectScoped } from "./gobject.ts";

/** One Wi-Fi network in range, with every access point of the same name counted as one. */
export type WifiNetwork = {
  readonly ssid: string;
  /** Signal strength, 0 to 100. */
  readonly strength: number;
  /** Whether joining needs a password or other credentials. */
  readonly secured: boolean;
  /** Whether the Wi-Fi device is connected to it. */
  readonly connected: boolean;
  /** Whether NetworkManager has a saved connection for it. */
  readonly saved: boolean;
};

/** The connection NetworkManager routes traffic through. */
export type PrimaryConnection =
  | { readonly type: "wifi"; readonly ssid: string; readonly strength: number }
  | { readonly type: "ethernet"; readonly name: string; readonly interfaceName: string }
  | { readonly type: "other"; readonly name: string }
  | { readonly type: "none" };

/** How far along a wired or VPN connection is. */
export type ConnectionStatus = "connected" | "connecting" | "disconnected";

/** The wired network, on an Ethernet device with a cable plugged in. */
export type WiredNetwork = {
  readonly status: ConnectionStatus;
  /** The active connection's name, or the device's interface name while disconnected. */
  readonly name: string;
};

/** A saved VPN or WireGuard connection. */
export type VpnConnection = {
  /** NetworkManager's id for the saved connection, which stays the same across renames. */
  readonly uuid: string;
  readonly name: string;
  readonly status: ConnectionStatus;
};

/** Everything the shell shows about networking, from NetworkManager. */
export type NetworkState = {
  /** False when NetworkManager isn't running, so the network toggles hide. */
  readonly available: boolean;
  readonly primary: PrimaryConnection;
  /** Whether the machine has a Wi-Fi device. */
  readonly wifiAvailable: boolean;
  /** Whether Wi-Fi is on: turned on, and not blocked by a hardware switch. */
  readonly wifiEnabled: boolean;
  /** False while a hardware switch, such as a laptop's airplane mode key, blocks Wi-Fi. */
  readonly wifiHardwareEnabled: boolean;
  /** Networks in range, the connected one first, then by signal strength. */
  readonly wifiNetworks: ReadonlyArray<WifiNetwork>;
  /** The wired network, or null while no Ethernet device has a cable plugged in. */
  readonly wired: WiredNetwork | null;
  /** Saved VPN and WireGuard connections, sorted by name. */
  readonly vpns: ReadonlyArray<VpnConnection>;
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

const unavailableState: NetworkState = {
  available: false,
  primary: { type: "none" },
  wifiAvailable: false,
  wifiEnabled: false,
  wifiHardwareEnabled: false,
  wifiNetworks: [],
  wired: null,
  vpns: [],
};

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

/**
 * Emits the state now and after every change NetworkManager reports. Signals only tick, and a
 * burst of them reads the state once. Access point strengths change with each scan, which the
 * device's `last-scan` reports, and the connected access point's strength changes between scans.
 * Plugging in a cable changes an Ethernet device's `carrier`.
 */
function watchState(client: NM.Client): Stream.Stream<NetworkState> {
  const ticks = Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        const deviceHandlers = new Map<NM.Device, Array<bigint>>();
        const strengthHandlers = new Map<
          NM.DeviceWifi,
          { readonly accessPoint: NM.AccessPoint; readonly handlerId: bigint }
        >();

        const unwatchStrength = (device: NM.DeviceWifi) => {
          const watched = strengthHandlers.get(device);

          if (watched === undefined) {
            return;
          }

          GObject.signalHandlerDisconnect(watched.accessPoint, watched.handlerId);
          strengthHandlers.delete(device);
        };
        // Follows the strength of the access point the device is connected to, moving to the
        // new one whenever it changes.
        const watchStrength = (device: NM.DeviceWifi) => {
          unwatchStrength(device);
          const accessPoint: NM.AccessPoint | null = device.getActiveAccessPoint();

          if (accessPoint === null) {
            return;
          }

          const handlerId = accessPoint.connect("notify::strength", tick);
          strengthHandlers.set(device, { accessPoint, handlerId });
        };

        const watchDevice = (device: NM.Device) => {
          // libnm can announce a device it already listed.
          if (deviceHandlers.has(device)) {
            return;
          }

          const handlerIds = [device.connect("state-changed", tick)];

          if (device instanceof NM.DeviceEthernet) {
            handlerIds.push(device.connect("notify::carrier", tick));
          }

          if (device instanceof NM.DeviceWifi) {
            handlerIds.push(
              device.connect("notify::active-access-point", () => {
                watchStrength(device);
                tick();
              }),
              device.connect("access-point-added", tick),
              device.connect("access-point-removed", tick),
              device.connect("notify::last-scan", tick),
            );
            watchStrength(device);
          }

          deviceHandlers.set(device, handlerIds);
        };
        const unwatchDevice = (device: NM.Device) => {
          for (const handlerId of deviceHandlers.get(device) ?? []) {
            GObject.signalHandlerDisconnect(device, handlerId);
          }

          deviceHandlers.delete(device);

          if (device instanceof NM.DeviceWifi) {
            unwatchStrength(device);
          }
        };

        // VPNs have no device of their own, so their progress comes from the active connection.
        const activeConnectionHandlers = new Map<
          string,
          { readonly activeConnection: NM.ActiveConnection; readonly handlerId: bigint }
        >();
        const watchActiveConnections = () => {
          const current = new Map(
            client
              .getActiveConnections()
              .map((activeConnection) => [activeConnection.getPath(), activeConnection]),
          );

          for (const [path, watched] of activeConnectionHandlers) {
            if (!current.has(path)) {
              GObject.signalHandlerDisconnect(watched.activeConnection, watched.handlerId);
              activeConnectionHandlers.delete(path);
            }
          }

          for (const [path, activeConnection] of current) {
            if (!activeConnectionHandlers.has(path)) {
              const handlerId = activeConnection.connect("state-changed", tick);
              activeConnectionHandlers.set(path, { activeConnection, handlerId });
            }
          }
        };

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const device of deviceHandlers.keys()) {
              unwatchDevice(device);
            }

            for (const { activeConnection, handlerId } of activeConnectionHandlers.values()) {
              GObject.signalHandlerDisconnect(activeConnection, handlerId);
            }
          }),
        );

        for (const device of client.getDevices()) {
          watchDevice(device);
        }

        watchActiveConnections();

        const clientSignals = [
          "notify::nm-running",
          "notify::wireless-enabled",
          "notify::wireless-hardware-enabled",
          "notify::primary-connection",
          "connection-added",
          "connection-removed",
        ] as const;

        for (const signal of clientSignals) {
          yield* connectScoped(client, () => client.connect(signal, tick));
        }

        yield* connectScoped(client, () =>
          client.connect("notify::active-connections", () => {
            watchActiveConnections();
            tick();
          }),
        );
        yield* connectScoped(client, () =>
          client.connect("device-added", (device: NM.Device) => {
            watchDevice(device);
            tick();
          }),
        );
        yield* connectScoped(client, () =>
          client.connect("device-removed", (device: NM.Device) => {
            unwatchDevice(device);
            tick();
          }),
        );

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

  // Reads the state after the signal that ticked has finished, never inside it, so a binding
  // that throws fails the stream rather than the signal, which would end the shell.
  return ticks.pipe(
    Stream.mapEffect(() =>
      Effect.yieldNow.pipe(Effect.andThen(Effect.sync(() => readState(client)))),
    ),
  );
}

function readState(client: NM.Client): NetworkState {
  if (!client.getNmRunning()) {
    return unavailableState;
  }

  const device = wifiDevice(client);
  const wifiHardwareEnabled = client.wirelessHardwareGetEnabled();

  return {
    available: true,
    primary: primaryConnection(client),
    wifiAvailable: device !== null,
    wifiEnabled: client.wirelessGetEnabled() && wifiHardwareEnabled,
    wifiHardwareEnabled,
    wifiNetworks: device === null ? [] : wifiNetworks(accessPointNetworks(client, device)),
    wired: wiredNetwork(client),
    vpns: vpnConnections(client),
  };
}

/** The Wi-Fi device the shell controls: the first one, as laptops have. */
function wifiDevice(client: NM.Client): NM.DeviceWifi | null {
  for (const device of client.getDevices()) {
    if (device instanceof NM.DeviceWifi) {
      return device;
    }
  }

  return null;
}

/**
 * The Ethernet device the shell controls: the first one with a cable plugged in. Virtual
 * Ethernet devices, like containers' veth pairs, have a device type of their own.
 */
function wiredDevice(client: NM.Client): NM.DeviceEthernet | null {
  for (const device of client.getDevices()) {
    if (
      device instanceof NM.DeviceEthernet &&
      device.getDeviceType() === NM.DeviceType.ETHERNET &&
      device.getState() !== NM.DeviceState.UNMANAGED &&
      device.getCarrier()
    ) {
      return device;
    }
  }

  return null;
}

function wiredNetwork(client: NM.Client): WiredNetwork | null {
  const device = wiredDevice(client);

  if (device === null) {
    return null;
  }

  const activeConnection: NM.ActiveConnection | null = device.getActiveConnection();
  const state = device.getState();
  let status: ConnectionStatus = "disconnected";

  if (state === NM.DeviceState.ACTIVATED) {
    status = "connected";
  } else if (state >= NM.DeviceState.PREPARE && state < NM.DeviceState.ACTIVATED) {
    status = "connecting";
  }

  return { status, name: activeConnection?.getId() ?? device.getIface() };
}

function isVpn(connection: NM.Connection): boolean {
  const type = connection.getConnectionType();
  return type === NM.SETTING_VPN_SETTING_NAME || type === NM.SETTING_WIREGUARD_SETTING_NAME;
}

/** Saved VPN and WireGuard connections, with how far along each one's active connection is. */
function vpnConnections(client: NM.Client): Array<VpnConnection> {
  const activeStates = new Map(
    client
      .getActiveConnections()
      .map((activeConnection) => [activeConnection.getUuid(), activeConnection.getState()]),
  );

  return client
    .getConnections()
    .filter(isVpn)
    .map((connection) => {
      const uuid = connection.getUuid();
      return { uuid, name: connection.getId(), status: vpnStatus(activeStates.get(uuid)) };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

function vpnStatus(state: number | undefined): ConnectionStatus {
  switch (state) {
    case NM.ActiveConnectionState.ACTIVATED:
      return "connected";
    case NM.ActiveConnectionState.ACTIVATING:
      return "connecting";
    default:
      return "disconnected";
  }
}

function primaryConnection(client: NM.Client): PrimaryConnection {
  const primary: NM.ActiveConnection | null = client.getPrimaryConnection();

  if (primary === null) {
    return { type: "none" };
  }

  const device = primary.getDevices()[0];

  switch (primary.getConnectionType()) {
    case NM.SETTING_WIRELESS_SETTING_NAME: {
      const accessPoint: NM.AccessPoint | null =
        device instanceof NM.DeviceWifi ? device.getActiveAccessPoint() : null;

      return {
        type: "wifi",
        ssid: (accessPoint === null ? null : ssidText(accessPoint.getSsid())) ?? primary.getId(),
        strength: accessPoint?.getStrength() ?? 0,
      };
    }
    case NM.SETTING_WIRED_SETTING_NAME:
      return { type: "ethernet", name: primary.getId(), interfaceName: device?.getIface() ?? "" };
    default:
      return { type: "other", name: primary.getId() };
  }
}

/** Every access point the device sees, as a network of its own. Hidden networks are left out. */
function accessPointNetworks(client: NM.Client, device: NM.DeviceWifi): Array<WifiNetwork> {
  const savedSsids = new Set(savedWifiConnections(client, device).map(({ ssid }) => ssid));
  const activeAccessPoint: NM.AccessPoint | null =
    device.getState() === NM.DeviceState.ACTIVATED ? device.getActiveAccessPoint() : null;

  return device.getAccessPoints().flatMap((accessPoint) => {
    const ssid = ssidText(accessPoint.getSsid());

    if (ssid === null) {
      return [];
    }

    return [
      {
        ssid,
        strength: accessPoint.getStrength(),
        secured: accessPointSecured(accessPoint),
        connected: accessPoint.getPath() === activeAccessPoint?.getPath(),
        saved: savedSsids.has(ssid),
      },
    ];
  });
}

/**
 * Saved Wi-Fi connections `device` can use, with the name of the network each one joins. libnm
 * marks `Device.filterConnections` as unsafe for bindings (gobject-introspection#305), and calling
 * it crashes libnm when the client is freed, so each connection is checked on its own instead.
 */
function savedWifiConnections(client: NM.Client, device: NM.DeviceWifi) {
  return client.getConnections().flatMap((connection) => {
    if (!device.connectionValid(connection)) {
      return [];
    }

    const wireless: NM.SettingWireless | null = connection.getSettingWireless();
    const ssid = wireless === null ? null : ssidText(wireless.getSsid());
    return ssid === null ? [] : [{ ssid, connection }];
  });
}

function accessPointSecured(accessPoint: NM.AccessPoint): boolean {
  return (
    (accessPoint.getFlags() & NM._80211ApFlags.PRIVACY) !== 0 ||
    accessPoint.getWpaFlags() !== NM._80211ApSecurityFlags.NONE ||
    accessPoint.getRsnFlags() !== NM._80211ApSecurityFlags.NONE
  );
}

/** A network name as text, or null for a hidden network, which has none. */
function ssidText(ssid: GLib.Bytes | null): string | null {
  const data = ssid?.getData() ?? null;

  if (data === null || data.length === 0) {
    return null;
  }

  return NM.utilsSsidToUtf8(data);
}

/**
 * Counts access points with the same name as one network, at the strongest one's strength,
 * then sorts the connected network first, then by strength and name.
 */
export function wifiNetworks(accessPoints: Iterable<WifiNetwork>): Array<WifiNetwork> {
  const networks = new Map<string, WifiNetwork>();

  for (const accessPoint of accessPoints) {
    const known = networks.get(accessPoint.ssid);

    if (known === undefined) {
      networks.set(accessPoint.ssid, accessPoint);
      continue;
    }

    const strongest = accessPoint.strength > known.strength ? accessPoint : known;
    networks.set(accessPoint.ssid, {
      ...strongest,
      connected: known.connected || accessPoint.connected,
      saved: known.saved || accessPoint.saved,
    });
  }

  return [...networks.values()].toSorted(
    (a, b) =>
      Number(b.connected) - Number(a.connected) ||
      b.strength - a.strength ||
      a.ssid.localeCompare(b.ssid),
  );
}
