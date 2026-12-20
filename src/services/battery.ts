import * as GObject from "@gtkx/gi/gobject";
import * as UPowerGlib from "@gtkx/gi/upowerglib";
import { Cause, Context, Effect, Layer, Queue, Schedule, Schema, Stream } from "effect";
import { connectScoped } from "./gobject.ts";

/** UPower couldn't be reached, or a read from it threw. */
class UPowerUnavailable extends Schema.TaggedError<
  UPowerUnavailable,
  { readonly brand: unique symbol }
>()("UPowerUnavailable", {
  cause: Schema.Defect(),
}) {}

/** Whether the battery is charging, from UPower's device state. */
export type BatteryChargeState =
  | "charging"
  | "discharging"
  | "empty"
  | "fully-charged"
  | "pending-charge"
  | "pending-discharge"
  | "unknown";

/** The battery of a connected device, such as a wireless mouse or headset. */
export type PeripheralBattery = {
  /** UPower's object path for the device, which stays the same while it's connected. */
  readonly id: string;
  /**
   * The device's model, or its vendor when UPower doesn't know the model, or else a plain name
   * for its kind, like "Mouse".
   */
  readonly name: string;
  /** UPower's name for the kind of device, such as `mouse`, `keyboard` or `headset`. */
  readonly kind: string;
  /** The charge, 0 to 100, in whole percentages. */
  readonly percentage: number;
  readonly state: BatteryChargeState;
  /** UPower's symbolic icon for the charge and state. */
  readonly iconName: string;
};

/**
 * The battery and power source, from UPower's display device, which combines every battery, and
 * the batteries of connected devices.
 */
export type BatteryState = {
  /** False on machines without a battery, or without UPower, so the battery pill hides. */
  readonly present: boolean;
  /** True while running on battery, which picks the idle timeouts. */
  readonly onBattery: boolean;
  /** The charge, 0 to 100, in whole percentages. */
  readonly percentage: number;
  readonly state: BatteryChargeState;
  /** UPower's estimate while discharging, or null when it has none. */
  readonly timeToEmptySeconds: number | null;
  /** UPower's estimate while charging, or null when it has none. */
  readonly timeToFullSeconds: number | null;
  /** UPower's symbolic icon for the charge and state, such as `battery-good-charging-symbolic`. */
  readonly iconName: string;
  /** Connected devices that report their charge, lowest charge first, then by name. */
  readonly peripherals: ReadonlyArray<PeripheralBattery>;
};

/** What `batteryState` reads from UPower's display device. */
export type DisplayDeviceReading = Pick<
  UPowerGlib.Device,
  "kind" | "isPresent" | "percentage" | "state" | "timeToEmpty" | "timeToFull" | "iconName"
>;

/** What `batteryState` reads from each of UPower's other devices. */
export type DeviceReading = Pick<
  UPowerGlib.Device,
  | "kind"
  | "isPresent"
  | "powerSupply"
  | "percentage"
  | "state"
  | "model"
  | "vendor"
  | "iconName"
  | "getObjectPath"
>;

const MISSING_ICON = "battery-missing-symbolic";

const unavailableState: BatteryState = {
  present: false,
  onBattery: false,
  percentage: 0,
  state: "unknown",
  timeToEmptySeconds: null,
  timeToFullSeconds: null,
  iconName: MISSING_ICON,
  peripherals: [],
};

/**
 * The battery and whether the machine runs on battery or AC power, from UPower. Without UPower
 * the machine counts as being on AC with no battery, so the service never fails to start.
 */
export class Battery extends Context.Service<
  Battery,
  {
    /** The current battery state, then the new state after every change. */
    readonly changes: Stream.Stream<BatteryState>;
  }
>()("hydatos-desktop/services/battery") {
  static readonly layer = Layer.effect(
    Battery,
    Effect.gen(function* () {
      // Connects on first use and only once. Waiting for UPower while the layer builds would
      // hold up the whole shared runtime, and with it every atom. A brief retry avoids a
      // startup race permanently sticking a laptop on AC power.
      const getClient = yield* Effect.cached(
        Effect.tryPromise({
          try: () => UPowerGlib.Client.newAsync(),
          catch: (cause) => new UPowerUnavailable({ cause }),
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.retry({ times: 2, schedule: Schedule.spaced("1 second") }),
          Effect.flatMap((client) =>
            Effect.try({
              try: () => {
                // UPower returns no display device when it fails to make one.
                const displayDevice: UPowerGlib.Device | null = client.getDisplayDevice();
                return displayDevice === null ? null : { client, displayDevice };
              },
              catch: (cause) => new UPowerUnavailable({ cause }),
            }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("UPower is unavailable", Cause.fail(error)).pipe(Effect.as(null)),
          ),
        ),
      );

      return Battery.of({
        changes: Stream.unwrap(
          Effect.map(getClient, (connection) => {
            if (connection === null) {
              return Stream.succeed(unavailableState);
            }

            const { client, displayDevice } = connection;

            const ticks = Stream.callback<ReadonlyArray<UPowerGlib.Device>>(
              (queue) =>
                Effect.gen(function* () {
                  let currentDevices: () => ReadonlyArray<UPowerGlib.Device> = () => [];
                  const tick = () => {
                    Queue.offerUnsafe(queue, currentDevices());
                  };

                  yield* connectScoped(client, () => client.connect("notify::on-battery", tick));
                  yield* connectScoped(displayDevice, () => displayDevice.connect("notify", tick));
                  currentDevices = yield* watchDevices(client, tick);

                  tick();
                }),
              { bufferSize: 1, strategy: "sliding" },
            );

            // Reads after the signal that ticked has finished, never inside it. A read that fails
            // shows the battery as unavailable rather than ending the stream, and with it `Idle`.
            const readState = (devices: ReadonlyArray<UPowerGlib.Device>) =>
              Effect.try({
                try: () => batteryState(displayDevice, client.getOnBattery(), devices),
                catch: (cause) => new UPowerUnavailable({ cause }),
              }).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("UPower is unavailable", Cause.fail(error)).pipe(
                    Effect.as(unavailableState),
                  ),
                ),
              );

            return ticks.pipe(
              Stream.mapEffect((devices) =>
                Effect.yieldNow.pipe(Effect.andThen(readState(devices))),
              ),
              Stream.changes,
            );
          }),
        ),
      });
    }),
  );
}

/**
 * Calls `tick` after any change to one of UPower's devices, and when one is added or removed,
 * until the scope closes.
 */
const watchDevices = Effect.fnUntraced(function* (client: UPowerGlib.Client, tick: () => void) {
  const deviceHandlers = new Map<
    string,
    { readonly device: UPowerGlib.Device; readonly handlerId: bigint }
  >();

  const watchDevice = (device: UPowerGlib.Device) => {
    const path = device.getObjectPath();

    // UPower can announce a device it already listed.
    if (deviceHandlers.has(path)) {
      return;
    }

    deviceHandlers.set(path, { device, handlerId: device.connect("notify", tick) });
  };
  const unwatchDevice = (path: string) => {
    const watched = deviceHandlers.get(path);

    if (watched === undefined) {
      return;
    }

    GObject.signalHandlerDisconnect(watched.device, watched.handlerId);
    deviceHandlers.delete(path);
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const path of deviceHandlers.keys()) {
        unwatchDevice(path);
      }
    }),
  );

  // UPower's GIR marks get_devices2 non-nullable, though it can return null on D-Bus failure.
  const initialDevices: ReadonlyArray<UPowerGlib.Device> | null = client.getDevices2();

  for (const device of initialDevices ?? []) {
    watchDevice(device);
  }

  yield* connectScoped(client, () =>
    client.connect("device-added", (device: UPowerGlib.Device) => {
      watchDevice(device);
      tick();
    }),
  );
  yield* connectScoped(client, () =>
    client.connect("device-removed", (path: string) => {
      unwatchDevice(path);
      tick();
    }),
  );

  return () => Array.from(deviceHandlers.values(), ({ device }) => device);
});

/**
 * The battery state from UPower's display device, whether the machine is on battery, and
 * UPower's other devices, of which only connected devices that report a charge count.
 */
export function batteryState(
  displayDevice: DisplayDeviceReading,
  onBattery: boolean,
  devices: Iterable<DeviceReading>,
): BatteryState {
  const peripherals = peripheralBatteries(devices);
  const present = displayDevice.kind === UPowerGlib.DeviceKind.BATTERY && displayDevice.isPresent;

  if (!present) {
    return { ...unavailableState, onBattery, peripherals };
  }

  return {
    present,
    onBattery,
    // Whole percentages, so UPower's tiny changes between readings don't each make a new state.
    percentage: Math.round(displayDevice.percentage),
    state: chargeState(displayDevice.state),
    timeToEmptySeconds: estimate(displayDevice.timeToEmpty),
    timeToFullSeconds: estimate(displayDevice.timeToFull),
    iconName: displayDevice.iconName ?? MISSING_ICON,
    peripherals,
  };
}

/**
 * Connected devices with a battery, lowest charge first so the ones running low come first, then
 * by name. The machine's own batteries and power supplies are left out, and so are devices that
 * report no charge, which UPower gives as 0%.
 */
function peripheralBatteries(devices: Iterable<DeviceReading>): Array<PeripheralBattery> {
  const peripherals: Array<PeripheralBattery> = [];

  for (const device of devices) {
    if (
      device.powerSupply ||
      device.kind === UPowerGlib.DeviceKind.LINE_POWER ||
      !device.isPresent ||
      device.percentage <= 0
    ) {
      continue;
    }

    const kind = UPowerGlib.Device.kindToString(device.kind);

    peripherals.push({
      id: device.getObjectPath(),
      // UPower gives an empty model or vendor when the device doesn't report one.
      name: device.model || device.vendor || (kindNames.get(kind) ?? "Device"),
      kind,
      percentage: Math.round(device.percentage),
      state: chargeState(device.state),
      iconName: device.iconName ?? MISSING_ICON,
    });
  }

  return peripherals.toSorted(
    (a, b) => a.percentage - b.percentage || a.name.localeCompare(b.name),
  );
}

// Names for UPower's kinds of device, for devices that report neither a model nor a vendor.
const kindNames = new Map([
  ["mouse", "Mouse"],
  ["keyboard", "Keyboard"],
  ["headphones", "Headphones"],
  ["headset", "Headset"],
  ["gaming-input", "Controller"],
  ["phone", "Phone"],
  ["tablet", "Tablet"],
]);

function chargeState(state: number): BatteryChargeState {
  switch (state) {
    case UPowerGlib.DeviceState.CHARGING:
      return "charging";
    case UPowerGlib.DeviceState.DISCHARGING:
      return "discharging";
    case UPowerGlib.DeviceState.EMPTY:
      return "empty";
    case UPowerGlib.DeviceState.FULLY_CHARGED:
      return "fully-charged";
    case UPowerGlib.DeviceState.PENDING_CHARGE:
      return "pending-charge";
    case UPowerGlib.DeviceState.PENDING_DISCHARGE:
      return "pending-discharge";
    default:
      return "unknown";
  }
}

/** UPower reports 0 seconds while it has no estimate. */
function estimate(seconds: bigint): number | null {
  return seconds > 0n ? Number(seconds) : null;
}
