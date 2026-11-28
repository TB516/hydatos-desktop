import * as UPowerGlib from "@gtkx/gi/upowerglib";
import { expect, test } from "vitest";
import { batteryState, type DisplayDeviceReading } from "./battery.ts";

const laptop: DisplayDeviceReading = {
  kind: UPowerGlib.DeviceKind.BATTERY,
  isPresent: true,
  percentage: 41.6,
  state: UPowerGlib.DeviceState.DISCHARGING,
  timeToEmpty: 5_400n,
  timeToFull: 0n,
  iconName: "battery-good-symbolic",
};

test("reads a discharging laptop battery in whole percentages, with no estimate where UPower has none", () => {
  expect(batteryState(laptop, true)).toEqual({
    present: true,
    onBattery: true,
    percentage: 42,
    state: "discharging",
    timeToEmptySeconds: 5_400,
    timeToFullSeconds: null,
    iconName: "battery-good-symbolic",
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

  expect(batteryState(desktop, false)).toEqual(
    expect.objectContaining({
      present: false,
      onBattery: false,
      iconName: "battery-missing-symbolic",
    }),
  );
});
