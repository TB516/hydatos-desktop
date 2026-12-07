// A stand-in power-profiles-daemon on the test worker's private D-Bus. Until the system tier
// runs the real daemon in its fallback mode, this serves the properties the shell reads and
// sets, with the daemon's change signal.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const DAEMON_PATH = "/org/freedesktop/UPower/PowerProfiles";

const daemonInterface = {
  name: "org.freedesktop.UPower.PowerProfiles",
  methods: [],
  properties: [
    { name: "ActiveProfile", type: "s", access: "readwrite" },
    { name: "Profiles", type: "aa{sv}", access: "read" },
    { name: "PerformanceDegraded", type: "s", access: "read" },
  ],
} as const satisfies DBusInterfaceSpec;

/**
 * Starts the stand-in daemon for the scope with `profiles`, owning its bus name on its own
 * connection.
 */
export const fakePowerProfiles = Effect.fn("fakePowerProfiles")(function* (options: {
  readonly activeProfile: string;
  readonly profiles: ReadonlyArray<string>;
  readonly performanceDegraded: string;
}) {
  const bus = yield* privateBus;
  let activeProfile = options.activeProfile;

  yield* exportDBusObject(
    bus,
    DAEMON_PATH,
    daemonInterface,
    {},
    {
      get: (name) => {
        switch (name) {
          case "ActiveProfile":
            return new GLib.Variant("s", activeProfile);
          case "Profiles":
            return new GLib.Variant(
              "aa{sv}",
              options.profiles.map((profile) => ({
                Profile: new GLib.Variant("s", profile),
                Driver: new GLib.Variant("s", "placeholder"),
              })),
            );
          case "PerformanceDegraded":
            return new GLib.Variant("s", options.performanceDegraded);
        }
      },
      set: (_name, value) => {
        [activeProfile] = value.getString();
        bus.emitSignal(
          null,
          DAEMON_PATH,
          "org.freedesktop.DBus.Properties",
          "PropertiesChanged",
          new GLib.Variant("(sa{sv}as)", [daemonInterface.name, { ActiveProfile: value }, []]),
        );
      },
    },
  );

  yield* ownBusName(bus, "org.freedesktop.UPower.PowerProfiles");
});
