import { Cause, Effect, Stream } from "effect";
import {
  Bluetooth,
  type BluetoothCallFailed,
  type BluetoothDevice,
  type BluetoothState,
} from "../services/bluetooth.ts";
import { shellRuntime } from "./runtime.ts";

export type { BluetoothDevice, BluetoothState };

/** The Bluetooth adapter and its paired devices, updated as they change. */
export const bluetoothState = shellRuntime.atom(
  Stream.unwrap(Bluetooth.useSync((bluetooth) => bluetooth.changes)),
);

function logFailure(control: Effect.Effect<void, BluetoothCallFailed>) {
  return control.pipe(
    Effect.catchTag("BluetoothCallFailed", (error) =>
      Effect.logError("Changing Bluetooth failed", Cause.fail(error)),
    ),
  );
}

/** Turns the Bluetooth adapter on or off. Failures go to the journal. */
export const setBluetoothPowered = shellRuntime.fn(
  Effect.fn("setBluetoothPowered")(function* (powered: boolean) {
    const bluetooth = yield* Bluetooth;
    yield* logFailure(bluetooth.setPowered(powered));
  }),
);

/**
 * Connects or disconnects a paired device. Connecting takes a while, so each device's request
 * runs alongside the others instead of cancelling them. Failures go to the journal.
 */
export const setBluetoothDeviceConnected = shellRuntime.fn(
  Effect.fn("setBluetoothDeviceConnected")(function* (input: {
    readonly path: string;
    readonly connected: boolean;
  }) {
    const bluetooth = yield* Bluetooth;
    yield* logFailure(bluetooth.setDeviceConnected(input.path, input.connected));
  }),
  { concurrent: true },
);
