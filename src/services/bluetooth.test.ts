import { expect, test } from "vitest";
import { bluetoothState } from "./bluetooth.ts";

// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- stands in for BlueZ's raw a{sv} properties
const device = (adapter: string, fields: Record<string, unknown>) => ({
  "org.bluez.Device1": {
    Adapter: adapter,
    Address: "AA:BB:CC:00:00:00",
    Paired: true,
    Connected: false,
    ...fields,
  },
});

test("lists the first adapter's paired devices, and skips objects that don't match BlueZ's API", () => {
  const state = bluetoothState({
    "/org/bluez": { "org.bluez.AgentManager1": {} },
    "/org/bluez/hci1": { "org.bluez.Adapter1": { Powered: false } },
    "/org/bluez/hci0": { "org.bluez.Adapter1": { Powered: true } },
    "/org/bluez/hci0/dev_1": device("/org/bluez/hci0", { Alias: "Keyboard", Name: "KB-100" }),
    "/org/bluez/hci0/dev_2": device("/org/bluez/hci0", { Address: "AA:BB:CC:00:00:02" }),
    "/org/bluez/hci0/dev_3": device("/org/bluez/hci0", { Alias: "Nearby phone", Paired: false }),
    "/org/bluez/hci0/dev_4": device("/org/bluez/hci0", { Alias: "Going away", Connected: null }),
    "/org/bluez/hci1/dev_5": device("/org/bluez/hci1", { Alias: "Other adapter's speaker" }),
  });

  expect(state).toEqual({
    available: true,
    powered: true,
    devices: [
      expect.objectContaining({ path: "/org/bluez/hci0/dev_2", name: "AA:BB:CC:00:00:02" }),
      expect.objectContaining({ path: "/org/bluez/hci0/dev_1", name: "Keyboard", icon: null }),
    ],
  });
});

test("is unavailable while BlueZ has no adapter", () => {
  expect(bluetoothState({ "/org/bluez": { "org.bluez.AgentManager1": {} } })).toEqual({
    available: false,
    powered: false,
    devices: [],
  });
});
