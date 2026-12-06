import { Stream } from "effect";
import { Battery } from "../services/battery.ts";
import type { BatteryState, PeripheralBattery } from "../services/battery.ts";
import { shellRuntime } from "./runtime.ts";

export type { BatteryState, PeripheralBattery };

/** The battery's charge and state, updated as they change. */
export const batteryState = shellRuntime.atom(
  Stream.unwrap(Battery.useSync((battery) => battery.changes)),
);
