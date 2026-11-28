import * as UPowerGlib from "@gtkx/gi/upowerglib";
import { Cause, Context, Effect, Layer, Queue, Schedule, Stream } from "effect";
import { connectScoped } from "./gobject.ts";

/** Whether the battery is charging, from UPower's device state. */
export type BatteryChargeState =
  | "charging"
  | "discharging"
  | "empty"
  | "fully-charged"
  | "pending-charge"
  | "pending-discharge"
  | "unknown";

/** The battery and power source, from UPower's display device, which combines every battery. */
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
};

/** What `batteryState` reads from UPower's display device. */
export type DisplayDeviceReading = Pick<
  UPowerGlib.Device,
  "kind" | "isPresent" | "percentage" | "state" | "timeToEmpty" | "timeToFull" | "iconName"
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
>()("hydatos-shell/Battery") {
  static readonly layer = Layer.effect(
    Battery,
    Effect.gen(function* () {
      // Connects on first use and only once. Waiting for UPower while the layer builds would
      // hold up the whole shared runtime, and with it every atom. A brief retry avoids a
      // startup race permanently sticking a laptop on AC power.
      const getClient = yield* Effect.cached(
        Effect.tryPromise(() => UPowerGlib.Client.newAsync()).pipe(
          Effect.timeout("5 seconds"),
          Effect.retry({ times: 2, schedule: Schedule.spaced("1 second") }),
          Effect.map((client) => {
            // UPower returns no display device when it fails to make one.
            const displayDevice: UPowerGlib.Device | null = client.getDisplayDevice();
            return displayDevice === null ? null : { client, displayDevice };
          }),
          Effect.catch((error) =>
            Effect.logWarning("UPower is unavailable", Cause.fail(error)).pipe(Effect.as(null)),
          ),
          // A GTKX binding that throws is a defect, which would otherwise stay cached.
          Effect.catchDefect((defect) =>
            Effect.logWarning("UPower is unavailable", Cause.die(defect)).pipe(Effect.as(null)),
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

            const ticks = Stream.callback<void>(
              (queue) =>
                Effect.gen(function* () {
                  const tick = () => {
                    Queue.offerUnsafe(queue, undefined);
                  };

                  yield* connectScoped(client, () => client.connect("notify::on-battery", tick));
                  yield* connectScoped(displayDevice, () => displayDevice.connect("notify", tick));

                  tick();
                }),
              { bufferSize: 1, strategy: "sliding" },
            );

            // Reads after the signal that ticked has finished, never inside it. A GTKX binding
            // that throws is a defect, which would otherwise end the stream and with it `Idle`.
            const readState = Effect.sync(() =>
              batteryState(displayDevice, client.getOnBattery()),
            ).pipe(
              Effect.catchDefect((defect) =>
                Effect.logWarning("UPower is unavailable", Cause.die(defect)).pipe(
                  Effect.as(unavailableState),
                ),
              ),
            );

            return ticks.pipe(
              Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readState))),
              Stream.changes,
            );
          }),
        ),
      });
    }),
  );
}

/** The battery state from UPower's display device and whether the machine is on battery. */
export function batteryState(device: DisplayDeviceReading, onBattery: boolean): BatteryState {
  const present = device.kind === UPowerGlib.DeviceKind.BATTERY && device.isPresent;

  if (!present) {
    return { ...unavailableState, onBattery };
  }

  return {
    present,
    onBattery,
    // Whole percentages, so UPower's tiny changes between readings don't each make a new state.
    percentage: Math.round(device.percentage),
    state: chargeState(device.state),
    timeToEmptySeconds: estimate(device.timeToEmpty),
    timeToFullSeconds: estimate(device.timeToFull),
    iconName: device.iconName ?? MISSING_ICON,
  };
}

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
