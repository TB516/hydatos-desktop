// A stand-in `systemd-homed` on the test worker's private D-Bus, serving the home list and the
// JSON user records the greeter reads.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const managerInterface = {
  name: "org.freedesktop.home1.Manager",
  methods: [
    { name: "ListHomes", args: [{ name: "homes", type: "a(susussso)", direction: "out" }] },
    {
      name: "GetUserRecordByName",
      args: [
        { name: "user_name", type: "s", direction: "in" },
        { name: "user_record", type: "s", direction: "out" },
        { name: "incomplete", type: "b", direction: "out" },
        { name: "bus_path", type: "o", direction: "out" },
      ],
    },
  ],
} as const satisfies DBusInterfaceSpec;

/**
 * Starts the stand-in for the scope, owning homed's bus name, with one home per JSON user record
 * in `records`, by user name.
 */
export const fakeHomed = Effect.fn("fakeHomed")(function* (
  records: ReadonlyMap<string, string | null>,
) {
  const bus = yield* privateBus;
  const path = (name: string) => `/org/freedesktop/home1/home/${name}`;

  yield* exportDBusObject(bus, "/org/freedesktop/home1", managerInterface, {
    ListHomes: (_parameters, invocation) => {
      const homes = [...records.keys()].map(
        (name, index): [string, number, string, number, string, string, string, string] => [
          name,
          60_000 + index,
          "inactive",
          60_000 + index,
          "",
          `/home/${name}`,
          "/bin/bash",
          path(name),
        ],
      );

      invocation.returnValue(new GLib.Variant("(a(susussso))", [homes]));
    },
    GetUserRecordByName: (parameters, invocation) => {
      const name = parameters.getChildValue(0).getString()[0];
      const record = records.get(name);

      if (record === undefined || record === null) {
        invocation.returnDbusError("org.freedesktop.home1.NoSuchHome", `No home ${name}`);
        return;
      }

      invocation.returnValue(new GLib.Variant("(sbo)", [record, false, path(name)]));
    },
  });

  yield* ownBusName(bus, "org.freedesktop.home1");
});
