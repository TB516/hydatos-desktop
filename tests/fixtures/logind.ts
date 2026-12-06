// A stand-in systemd-logind Manager on the test worker's private D-Bus, serving the
// `BlockInhibited` property the shell follows, with logind's change signal in both forms.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const MANAGER_PATH = "/org/freedesktop/login1";

const managerInterface = {
  name: "org.freedesktop.login1.Manager",
  methods: [],
  properties: [{ name: "BlockInhibited", type: "s", access: "read" }],
} as const satisfies DBusInterfaceSpec;

/**
 * Starts the stand-in Manager for the scope with `blockInhibited`, owning logind's bus name on
 * its own connection. Returns ways to change it, sending the new value along or only saying
 * it's out of date.
 */
export const fakeLogind = Effect.fn("fakeLogind")(function* (options: {
  readonly blockInhibited: string;
}) {
  const bus = yield* privateBus;
  let blockInhibited = options.blockInhibited;

  const changeTo = (value: string, sendValue: boolean) => {
    blockInhibited = value;
    const changed = sendValue ? { BlockInhibited: new GLib.Variant("s", value) } : {};
    const invalidated = sendValue ? [] : ["BlockInhibited"];

    bus.emitSignal(
      null,
      MANAGER_PATH,
      "org.freedesktop.DBus.Properties",
      "PropertiesChanged",
      new GLib.Variant("(sa{sv}as)", [managerInterface.name, changed, invalidated]),
    );
  };

  yield* exportDBusObject(
    bus,
    MANAGER_PATH,
    managerInterface,
    {},
    {
      get: () => new GLib.Variant("s", blockInhibited),
      set: () => {},
    },
  );

  yield* ownBusName(bus, "org.freedesktop.login1");

  return {
    /** Changes `BlockInhibited`, sending the new value in the signal. */
    change: (value: string) => Effect.sync(() => changeTo(value, true)),
    /** Changes `BlockInhibited`, only invalidating it in the signal, so it has to be read. */
    invalidate: (value: string) => Effect.sync(() => changeTo(value, false)),
  };
});
