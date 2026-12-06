import * as UPowerGlib from "@gtkx/gi/upowerglib";
import { expect, test } from "vitest";
import { batteryState } from "./battery.ts";
import type { DeviceReading, DisplayDeviceReading } from "./battery.ts";

const laptop: DisplayDeviceReading = {
  kind: UPowerGlib.DeviceKind.BATTERY,
  isPresent: true,
  percentage: 41.6,
  state: UPowerGlib.DeviceState.DISCHARGING,
  timeToEmpty: 5400n,
  timeToFull: 0n,
  iconName: "battery-good-symbolic",
};

test("reads a discharging laptop battery in whole percentages, with no estimate where UPower has none", () => {
  expect(batteryState(laptop, true, [])).toEqual({
    present: true,
    onBattery: true,
    percentage: 42,
    state: "discharging",
    timeToEmptySeconds: 5400,
    timeToFullSeconds: null,
    iconName: "battery-good-symbolic",
    peripherals: [],
  });
});

test("has no battery on a desktop, whose display device is of unknown kind", () => {
  const desktop = {
    ...laptop,
    kind: UPowerGlib.DeviceKind.UNKNOWN,
    isPresent: false,
    percentage: 0,
    state: UPowerGlib.DeviceState.UNKNOWN,
    timeToEmpty: 0n,
    iconName: "battery-missing-symbolic",
  };

  expect(batteryState(desktop, false, [])).toEqual(
    expect.objectContaining({
      present: false,
      onBattery: false,
      iconName: "battery-missing-symbolic",
    }),
  );
});

test("lists connected devices that report a charge, lowest first, without the machine's own power", () => {
  const device = (
    reading: Partial<DeviceReading> & Pick<DeviceReading, "kind">,
  ): DeviceReading => ({
    isPresent: true,
    powerSupply: false,
    percentage: 0,
    state: UPowerGlib.DeviceState.DISCHARGING,
    model: null,
    vendor: null,
    iconName: "battery-good-symbolic",
    getObjectPath: () => `/org/freedesktop/UPower/devices/${reading.kind}`,
    ...reading,
  });
  const devices = [
    device({ kind: UPowerGlib.DeviceKind.LINE_POWER, powerSupply: true, percentage: 0 }),
    device({ kind: UPowerGlib.DeviceKind.BATTERY, powerSupply: true, percentage: 41.6 }),
    device({ kind: UPowerGlib.DeviceKind.MOUSE, model: "", vendor: "Logitech", percentage: 55.4 }),
    device({ kind: UPowerGlib.DeviceKind.KEYBOARD, model: "", percentage: 80 }),
    device({
      kind: UPowerGlib.DeviceKind.HEADSET,
      model: "Headset",
      isPresent: false,
      percentage: 30,
    }),
    // Paired but reporting no charge.
    device({ kind: UPowerGlib.DeviceKind.PHONE, model: "Phone" }),
  ];

  expect(batteryState(laptop, true, devices).peripherals).toEqual([
    expect.objectContaining({ name: "Logitech", kind: "mouse", percentage: 55 }),
    // Named for its kind, since it reports neither a model nor a vendor.
    {
      id: `/org/freedesktop/UPower/devices/${UPowerGlib.DeviceKind.KEYBOARD}`,
      name: "Keyboard",
      kind: "keyboard",
      percentage: 80,
      state: "discharging",
      iconName: "battery-good-symbolic",
    },
  ]);
});
