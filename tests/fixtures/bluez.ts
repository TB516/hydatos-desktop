// A stand-in BlueZ on the test worker's private D-Bus. Neither test tier has Bluetooth hardware,
// so it serves the parts of BlueZ's API the shell uses: the object manager, the adapter's
// `Powered` property and devices' `Connect` and `Disconnect`, with BlueZ's change signals.

import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const ADAPTER_PATH = "/org/bluez/hci0";

const objectManagerInterface = {
  name: "org.freedesktop.DBus.ObjectManager",
  methods: [
    {
      name: "GetManagedObjects",
      args: [{ name: "objects", type: "a{oa{sa{sv}}}", direction: "out" }],
    },
  ],
} as const satisfies DBusInterfaceSpec;

const adapterInterface = {
  name: "org.bluez.Adapter1",
  methods: [],
  properties: [{ name: "Powered", type: "b", access: "readwrite" }],
} as const satisfies DBusInterfaceSpec;

const deviceInterface = {
  name: "org.bluez.Device1",
  methods: [
    { name: "Connect", args: [] },
    { name: "Disconnect", args: [] },
  ],
} as const satisfies DBusInterfaceSpec;

/** A device the stand-in BlueZ knows. */
export type FakeBluezDevice = {
  readonly address: string;
  readonly name: string;
  readonly icon: string;
  readonly paired: boolean;
  readonly connected: boolean;
  /** The percentage `org.bluez.Battery1` reports, for devices that have one. */
  readonly battery?: number;
};

type Properties = Record<string, GLib.Variant>;

/** BlueZ's object path for the device with `address` on the stand-in's adapter. */
export function bluezDevicePath(address: string): string {
  return `${ADAPTER_PATH}/dev_${address.replaceAll(":", "_")}`;
}

/**
 * Starts the stand-in BlueZ for the scope, with one adapter and `devices`, owning `org.bluez`
 * on its own connection. Returns a way to add a device, like pairing one.
 */
export const fakeBluez = Effect.fn("fakeBluez")(function* (options: {
  readonly powered: boolean;
  readonly devices: ReadonlyArray<FakeBluezDevice>;
}) {
  const bus = yield* privateBus;
  let powered = options.powered;
  const devices = new Map<string, FakeBluezDevice>();

  const changed = (path: string, interfaceName: string, properties: Properties) => {
    bus.emitSignal(
      null,
      path,
      "org.freedesktop.DBus.Properties",
      "PropertiesChanged",
      new GLib.Variant("(sa{sv}as)", [interfaceName, properties, []]),
    );
  };

  const managedObjects = () => {
    const objects = new Map<string, Record<string, Properties>>([
      [
        ADAPTER_PATH,
        {
          [adapterInterface.name]: {
            Address: new GLib.Variant("s", "00:11:22:33:44:55"),
            Powered: new GLib.Variant("b", powered),
          },
        },
      ],
    ]);

    for (const [path, device] of devices) {
      objects.set(path, deviceInterfaces(device));
    }

    return Object.fromEntries(objects);
  };

  const exportDevice = (device: FakeBluezDevice) => {
    const path = bluezDevicePath(device.address);
    devices.set(path, device);

    const setConnected = (connected: boolean, invocation: Gio.DBusMethodInvocation) => {
      devices.set(path, { ...device, connected });
      changed(path, deviceInterface.name, { Connected: new GLib.Variant("b", connected) });
      invocation.returnValue(null);
    };

    return exportDBusObject(bus, path, deviceInterface, {
      Connect: (_parameters, invocation) => setConnected(true, invocation),
      Disconnect: (_parameters, invocation) => setConnected(false, invocation),
    });
  };

  yield* exportDBusObject(bus, "/", objectManagerInterface, {
    GetManagedObjects: (_parameters, invocation) => {
      invocation.returnValue(new GLib.Variant("(a{oa{sa{sv}}})", [managedObjects()]));
    },
  });

  yield* exportDBusObject(
    bus,
    ADAPTER_PATH,
    adapterInterface,
    {},
    {
      get: () => new GLib.Variant("b", powered),
      set: (_name, value) => {
        powered = value.getBoolean();
        changed(ADAPTER_PATH, adapterInterface.name, { Powered: value });
      },
    },
  );

  for (const device of options.devices) {
    yield* exportDevice(device);
  }

  yield* ownBusName(bus, "org.bluez");

  return {
    /** Adds a device for the rest of the scope and announces it, as pairing a new one does. */
    addDevice: Effect.fn("FakeBluez.addDevice")(function* (device: FakeBluezDevice) {
      yield* exportDevice(device);
      bus.emitSignal(
        null,
        "/",
        objectManagerInterface.name,
        "InterfacesAdded",
        new GLib.Variant("(oa{sa{sv}})", [
          bluezDevicePath(device.address),
          deviceInterfaces(device),
        ]),
      );
    }),
  };
});

function deviceInterfaces(device: FakeBluezDevice) {
  return {
    [deviceInterface.name]: {
      Adapter: new GLib.Variant("o", ADAPTER_PATH),
      Address: new GLib.Variant("s", device.address),
      Alias: new GLib.Variant("s", device.name),
      Name: new GLib.Variant("s", device.name),
      Icon: new GLib.Variant("s", device.icon),
      Paired: new GLib.Variant("b", device.paired),
      Connected: new GLib.Variant("b", device.connected),
    },
    ...(device.battery !== undefined && {
      "org.bluez.Battery1": { Percentage: new GLib.Variant("y", device.battery) },
    }),
  };
}
