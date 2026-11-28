import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import {
  callDBus,
  getSystemBus,
  nameOwnerChanged,
  propertiesChanged,
  setDBusProperty,
  subscribeDBusSignal,
} from "./dbus.ts";

const BLUEZ_BUS_NAME = "org.bluez";
const OBJECT_MANAGER_INTERFACE = "org.freedesktop.DBus.ObjectManager";
const ADAPTER_INTERFACE = "org.bluez.Adapter1";
const DEVICE_INTERFACE = "org.bluez.Device1";
const BATTERY_INTERFACE = "org.bluez.Battery1";

/** The `org.bluez.Device1` properties the state reads, so a change to one is worth a new read. */
const SHOWN_DEVICE_PROPERTIES = new Set(["Paired", "Connected", "Alias", "Name", "Icon"]);

/** One paired Bluetooth device. */
export type BluetoothDevice = {
  /** BlueZ's object path for the device, which the controls take. */
  readonly path: string;
  readonly address: string;
  /** The name to show people: the device's alias, which the user may have changed. */
  readonly name: string;
  /** A freedesktop icon name for the kind of device, such as `audio-headset`, or null. */
  readonly icon: string | null;
  readonly connected: boolean;
  /** The battery percentage, 0 to 100, for devices that report one. */
  readonly battery: number | null;
};

/** Everything the shell shows about Bluetooth, from BlueZ. */
export type BluetoothState = {
  /** False without BlueZ or a Bluetooth adapter, so the Bluetooth toggle hides. */
  readonly available: boolean;
  /** Whether the adapter is on. */
  readonly powered: boolean;
  /** The adapter's paired devices, connected ones first, then by name. */
  readonly devices: ReadonlyArray<BluetoothDevice>;
};

/** BlueZ refused to turn the adapter on or off, or to connect or disconnect a device. */
export class BluetoothCallFailed extends Schema.TaggedError<
  BluetoothCallFailed,
  { readonly brand: unique symbol }
>()("BluetoothCallFailed", {
  message: Schema.String,
}) {}

const unavailableState: BluetoothState = { available: false, powered: false, devices: [] };

// BlueZ always sets these, but an object that's going away can be missing some, so each object
// is decoded on its own and one that doesn't match is skipped.
const BluezObject = Schema.Struct({
  [ADAPTER_INTERFACE]: Schema.optional(Schema.Struct({ Powered: Schema.Boolean })),
  [DEVICE_INTERFACE]: Schema.optional(
    Schema.Struct({
      Adapter: Schema.String,
      Address: Schema.String,
      Alias: Schema.optional(Schema.String),
      Name: Schema.optional(Schema.String),
      Icon: Schema.optional(Schema.String),
      Paired: Schema.Boolean,
      Connected: Schema.Boolean,
    }),
  ),
  [BATTERY_INTERFACE]: Schema.optional(Schema.Struct({ Percentage: Schema.Finite })),
});
type BluezObject = typeof BluezObject.Type;

const ManagedObjects = Schema.Record(Schema.String, Schema.Unknown);
const decodeManagedObjects = Schema.decodeUnknownOption(ManagedObjects);
const decodeBluezObject = Schema.decodeUnknownOption(BluezObject);

const makeBluetooth = Effect.fnUntraced(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
) {
  // Connects on first use, so the shared runtime never waits on the system bus.
  const getBus = yield* Effect.cached(connect);

  const requireBus = getBus.pipe(
    Effect.filterOrFail(
      (bus) => bus !== null,
      () => new BluetoothCallFailed({ message: "No system bus to reach BlueZ through" }),
    ),
  );

  /** The unpacked reply of BlueZ's `GetManagedObjects`, or a failure when BlueZ isn't running. */
  const getManagedObjects = (bus: Gio.DBusConnection) =>
    callDBus(bus, {
      busName: BLUEZ_BUS_NAME,
      objectPath: "/",
      interfaceName: OBJECT_MANAGER_INTERFACE,
      method: "GetManagedObjects",
      replyType: "(a{oa{sa{sv}}})",
    }).pipe(
      Effect.map((reply) => reply.getChildValue(0).recursiveUnpack()),
      Effect.mapError((error) => new BluetoothCallFailed({ message: error.message })),
    );

  const readState = (bus: Gio.DBusConnection) =>
    getManagedObjects(bus).pipe(
      Effect.map(bluetoothState),
      Effect.catch((error) =>
        Effect.logWarning("BlueZ is unavailable", Cause.fail(error)).pipe(
          Effect.as(unavailableState),
        ),
      ),
      // A GTKX binding that throws is a defect, which would otherwise end the stream.
      Effect.catchDefect((defect) =>
        Effect.logWarning("BlueZ is unavailable", Cause.die(defect)).pipe(
          Effect.as(unavailableState),
        ),
      ),
    );

  return Bluetooth.of({
    changes: Stream.unwrap(
      Effect.map(getBus, (bus) => {
        if (bus === null) {
          return Stream.succeed(unavailableState);
        }

        return watchBluez(bus).pipe(
          // Reads after the signal that ticked has finished, never inside it.
          Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readState(bus)))),
          Stream.changes,
        );
      }),
    ),

    setPowered: Effect.fn("Bluetooth.setPowered")(function* (powered: boolean) {
      const bus = yield* requireBus;
      const adapter = defaultAdapter(bluezObjects(yield* getManagedObjects(bus)));

      if (adapter === undefined) {
        return yield* new BluetoothCallFailed({ message: "There's no Bluetooth adapter" });
      }

      yield* setDBusProperty(
        bus,
        { busName: BLUEZ_BUS_NAME, objectPath: adapter.path, interfaceName: ADAPTER_INTERFACE },
        "Powered",
        new GLib.Variant("b", powered),
      ).pipe(Effect.mapError((error) => new BluetoothCallFailed({ message: error.message })));
    }),

    setDeviceConnected: Effect.fn("Bluetooth.setDeviceConnected")(function* (
      path: string,
      connected: boolean,
    ) {
      const bus = yield* requireBus;

      yield* callDBus(bus, {
        busName: BLUEZ_BUS_NAME,
        objectPath: path,
        interfaceName: DEVICE_INTERFACE,
        method: connected ? "Connect" : "Disconnect",
      }).pipe(Effect.mapError((error) => new BluetoothCallFailed({ message: error.message })));
    }),
  });
});

/**
 * Bluetooth from BlueZ on the system bus: whether the adapter is on, and the paired devices.
 * Without BlueZ or an adapter the state reports `available: false`, so the service never fails
 * to start, and it picks BlueZ up when it starts later.
 */
export class Bluetooth extends Context.Service<
  Bluetooth,
  {
    /** The current Bluetooth state, then the new state after every change. */
    readonly changes: Stream.Stream<BluetoothState>;
    /** Turns the adapter on or off. */
    readonly setPowered: (powered: boolean) => Effect.Effect<void, BluetoothCallFailed>;
    /** Connects or disconnects the paired device at BlueZ object path `path`. */
    readonly setDeviceConnected: (
      path: string,
      connected: boolean,
    ) => Effect.Effect<void, BluetoothCallFailed>;
  }
>()("hydatos-shell/Bluetooth") {
  /** Talks to the BlueZ on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(Bluetooth, makeBluetooth(Effect.succeed(bus)));
  }

  static readonly layer = Layer.effect(Bluetooth, makeBluetooth(getSystemBus));
}

/**
 * Ticks now and after every change BlueZ announces: objects added or removed, a property the
 * shell shows changing, or BlueZ starting or stopping. A burst of signals reads the state once.
 */
function watchBluez(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* subscribeDBusSignal(
          bus,
          {
            sender: BLUEZ_BUS_NAME,
            interfaceName: OBJECT_MANAGER_INTERFACE,
            member: null,
            objectPath: "/",
          },
          tick,
        );
        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(BLUEZ_BUS_NAME, null, ADAPTER_INTERFACE),
          tick,
        );
        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(BLUEZ_BUS_NAME, null, BATTERY_INTERFACE),
          tick,
        );
        // Devices in range change their signal strength and advertising data many times a
        // second during a scan, which the shell doesn't show.
        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(BLUEZ_BUS_NAME, null, DEVICE_INTERFACE),
          (parameters) => {
            // Leaves the changed values packed, since only their names matter.
            const [, changed, invalidated] = parameters.deepUnpack<"(sa{sv}as)">();
            const names = [...Object.keys(changed), ...invalidated];

            if (names.some((name) => SHOWN_DEVICE_PROPERTIES.has(name))) {
              tick();
            }
          },
        );
        yield* subscribeDBusSignal(bus, nameOwnerChanged(BLUEZ_BUS_NAME), tick);

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

type BluezObjects = ReadonlyArray<readonly [path: string, object: BluezObject]>;

/** Decodes the unpacked reply of `GetManagedObjects`, sorted by object path. */
function bluezObjects(managedObjects: unknown): BluezObjects {
  const objects = Option.getOrElse(decodeManagedObjects(managedObjects), () => ({}));

  return Object.entries(objects)
    .flatMap(([path, object]) => {
      const decoded = decodeBluezObject(object);
      return Option.isSome(decoded) ? [[path, decoded.value] as const] : [];
    })
    .toSorted(([a], [b]) => a.localeCompare(b));
}

/** The adapter the shell controls: the first one, like GNOME's default adapter. */
function defaultAdapter(objects: BluezObjects) {
  for (const [path, object] of objects) {
    const adapter = object[ADAPTER_INTERFACE];

    if (adapter !== undefined) {
      return { path, powered: adapter.Powered };
    }
  }

  return undefined;
}

/** The Bluetooth state from the unpacked reply of BlueZ's `GetManagedObjects`. */
export function bluetoothState(managedObjects: unknown): BluetoothState {
  const objects = bluezObjects(managedObjects);
  const adapter = defaultAdapter(objects);

  if (adapter === undefined) {
    return unavailableState;
  }

  const devices = objects
    .flatMap(([path, object]): Array<BluetoothDevice> => {
      const device = object[DEVICE_INTERFACE];

      if (device === undefined || !device.Paired || device.Adapter !== adapter.path) {
        return [];
      }

      return [
        {
          path,
          address: device.Address,
          name: device.Alias ?? device.Name ?? device.Address,
          icon: device.Icon ?? null,
          connected: device.Connected,
          battery: object[BATTERY_INTERFACE]?.Percentage ?? null,
        },
      ];
    })
    .toSorted((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));

  return { available: true, powered: adapter.powered, devices };
}
