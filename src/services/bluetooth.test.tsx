import { expect, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { bluezDevicePath, fakeBluez } from "../../tests/fixtures/bluez.ts";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import type { NextState } from "../../tests/fixtures/streams.ts";
import { Bluetooth } from "./bluetooth.ts";
import type { BluetoothState } from "./bluetooth.ts";

const headphones = {
  address: "AA:BB:CC:00:00:01",
  name: "Headphones",
  icon: "audio-headphones",
  paired: true,
  connected: false,
  battery: 80,
};

const mouse = {
  address: "AA:BB:CC:00:00:02",
  name: "Mouse",
  icon: "input-mouse",
  paired: true,
  connected: true,
};

/**
 * Runs `use` against a Bluetooth service on its own connection to the worker's private bus,
 * with a way to wait for its next state that matches a predicate. The connections close and
 * give up their bus names with the test's scope, even when it times out.
 */
function withBluetooth<A, E>(
  use: (
    bluetooth: Bluetooth["Service"],
    nextState: NextState<BluetoothState>,
  ) => Effect.Effect<A, E, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const bus = yield* privateBus;

    return yield* Effect.gen(function* () {
      const bluetooth = yield* Bluetooth;
      const nextState = yield* watchStates(bluetooth.changes);
      return yield* use(bluetooth, nextState);
    }).pipe(Effect.provide(Bluetooth.layerOn(bus)));
  });
}

it.live("reports the adapter and its paired devices from BlueZ, connected first", () =>
  withBluetooth((_bluetooth, nextState) =>
    Effect.gen(function* () {
      yield* fakeBluez({ powered: true, devices: [headphones, mouse] });
      const state = yield* nextState((state) => state.available);

      expect(state).toEqual({
        available: true,
        powered: true,
        devices: [
          {
            path: bluezDevicePath(mouse.address),
            address: mouse.address,
            name: "Mouse",
            icon: "input-mouse",
            connected: true,
            battery: null,
          },
          {
            path: bluezDevicePath(headphones.address),
            address: headphones.address,
            name: "Headphones",
            icon: "audio-headphones",
            connected: false,
            battery: 80,
          },
        ],
      });
    }),
  ),
);

it.live("turns the adapter off, connects devices, and follows newly paired ones", () =>
  withBluetooth((bluetooth, nextState) =>
    Effect.gen(function* () {
      const bluez = yield* fakeBluez({ powered: true, devices: [headphones] });
      yield* nextState((state) => state.available);

      yield* bluetooth.setPowered(false);
      const poweredOff = yield* nextState((state) => !state.powered);

      yield* bluetooth.setDeviceConnected(bluezDevicePath(headphones.address), true);
      const connected = yield* nextState((state) =>
        state.devices.some((device) => device.connected),
      );

      yield* bluez.addDevice({ ...mouse, connected: false });
      const paired = yield* nextState((state) => state.devices.length === 2);

      expect(poweredOff.powered).toBe(false);
      expect(connected.devices).toEqual([
        expect.objectContaining({ name: "Headphones", connected: true }),
      ]);
      expect(paired.devices.map((device) => [device.name, device.connected])).toEqual([
        ["Headphones", true],
        ["Mouse", false],
      ]);
    }),
  ),
);

it.live(
  "reports unavailable without BlueZ, picks BlueZ up when it starts, and drops it when it stops",
  () =>
    withBluetooth((bluetooth, nextState) =>
      Effect.gen(function* () {
        const before = yield* nextState(() => true);
        const setPowered = yield* bluetooth.setPowered(true).pipe(Effect.flip);

        // A child of the test's scope, so BlueZ still stops if the test fails before stopping it.
        const bluezScope = yield* Scope.fork(yield* Scope.Scope);
        yield* fakeBluez({ powered: true, devices: [mouse] }).pipe(Scope.provide(bluezScope));
        const started = yield* nextState(() => true);

        yield* Scope.close(bluezScope, Exit.void);
        const stopped = yield* nextState(() => true);

        expect(before).toEqual({ available: false, powered: false, devices: [] });
        expect(setPowered._tag).toBe("BluetoothCallFailed");
        expect(started).toEqual(
          expect.objectContaining({
            available: true,
            devices: [expect.objectContaining({ name: "Mouse" })],
          }),
        );
        expect(stopped).toEqual({ available: false, powered: false, devices: [] });
      }),
    ),
);
