import { Effect, Stream } from "effect";
import { Bluetooth } from "../services/bluetooth.ts";
import type { BluetoothDevice, BluetoothState } from "../services/bluetooth.ts";
import { shellRuntime } from "./runtime.ts";

export type { BluetoothDevice, BluetoothState };

/** Sends a failed control to the journal, as the controls show nothing of their own. */
const logFailure = { log: "Error", message: "Changing Bluetooth failed" } as const;

/** The Bluetooth adapter and its paired devices, updated as they change. */
export const bluetoothState = shellRuntime.atom(
  Stream.unwrap(Bluetooth.useSync((bluetooth) => bluetooth.changes)),
);

/** Turns the Bluetooth adapter on or off. Failures go to the journal. */
export const setBluetoothPowered = shellRuntime.fn(
  Effect.fn("setBluetoothPowered")(function* (powered: boolean) {
    const bluetooth = yield* Bluetooth;
    yield* bluetooth.setPowered(powered).pipe(Effect.ignore(logFailure));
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
    yield* bluetooth
      .setDeviceConnected(input.path, input.connected)
      .pipe(Effect.ignore(logFailure));
  }),
  { concurrent: true },
);
