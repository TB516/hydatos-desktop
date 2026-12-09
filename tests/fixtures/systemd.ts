// A stand-in systemd Manager on the test worker's private D-Bus, serving the bootc and OSTree
// units the shell follows for staged updates, with systemd's unit signals. Tests can't run the
// real system manager or stage a real update.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const MANAGER_PATH = "/org/freedesktop/systemd1";

const unitPaths = {
  "bootc-finalize-staged.service":
    "/org/freedesktop/systemd1/unit/bootc_2dfinalize_2dstaged_2eservice",
  "ostree-finalize-staged.service":
    "/org/freedesktop/systemd1/unit/ostree_2dfinalize_2dstaged_2eservice",
  "bootc-fetch-apply-updates.service":
    "/org/freedesktop/systemd1/unit/bootc_2dfetch_2dapply_2dupdates_2eservice",
};

/** One of the units the stand-in serves. */
export type FakeUnit = keyof typeof unitPaths;

const managerInterface = {
  name: "org.freedesktop.systemd1.Manager",
  methods: [
    {
      name: "GetUnit",
      args: [
        { name: "name", type: "s", direction: "in" },
        { name: "unit", type: "o", direction: "out" },
      ],
    },
    { name: "Subscribe", args: [] },
    { name: "Unsubscribe", args: [] },
  ],
  signals: [
    {
      name: "UnitNew",
      args: [
        { name: "id", type: "s" },
        { name: "unit", type: "o" },
      ],
    },
    {
      name: "UnitRemoved",
      args: [
        { name: "id", type: "s" },
        { name: "unit", type: "o" },
      ],
    },
  ],
} as const satisfies DBusInterfaceSpec;

const unitInterface = {
  name: "org.freedesktop.systemd1.Unit",
  methods: [],
  properties: [{ name: "ActiveState", type: "s", access: "read" }],
} as const satisfies DBusInterfaceSpec;

/**
 * Starts the stand-in Manager for the scope with the units in `loaded` and their `ActiveState`,
 * owning systemd's bus name on its own connection. Returns a way to change a unit's state, or
 * unload it with null, sending the signal systemd would.
 */
export const fakeSystemd = Effect.fn("fakeSystemd")(function* (
  loaded: Partial<Record<FakeUnit, string>>,
) {
  const bus = yield* privateBus;
  const states = new Map<string, string>(Object.entries(loaded));

  const emitManager = (signal: "UnitNew" | "UnitRemoved", unit: FakeUnit) => {
    bus.emitSignal(
      null,
      MANAGER_PATH,
      managerInterface.name,
      signal,
      GLib.Variant.newTuple([
        GLib.Variant.newString(unit),
        GLib.Variant.newObjectPath(unitPaths[unit]),
      ]),
    );
  };

  yield* exportDBusObject(bus, MANAGER_PATH, managerInterface, {
    GetUnit: (parameters, invocation) => {
      const [name] = parameters.getChildValue(0).getString();
      const path = new Map<string, string>(Object.entries(unitPaths)).get(name);

      if (path === undefined || !states.has(name)) {
        invocation.returnDbusError(
          "org.freedesktop.systemd1.NoSuchUnit",
          `Unit ${name} not loaded.`,
        );
        return;
      }

      invocation.returnValue(GLib.Variant.newTuple([GLib.Variant.newObjectPath(path)]));
    },
    Subscribe: (_parameters, invocation) => invocation.returnValue(null),
    Unsubscribe: (_parameters, invocation) => invocation.returnValue(null),
  });

  for (const [unit, path] of Object.entries(unitPaths)) {
    yield* exportDBusObject(
      bus,
      path,
      unitInterface,
      {},
      {
        get: () => new GLib.Variant("s", states.get(unit) ?? "inactive"),
        set: () => {},
      },
    );
  }

  yield* ownBusName(bus, "org.freedesktop.systemd1");

  return {
    /** Sets `unit`'s `ActiveState`, loading it first if it wasn't, or unloads it with null. */
    setUnit: (unit: FakeUnit, activeState: string | null) =>
      Effect.sync(() => {
        if (activeState === null) {
          states.delete(unit);
          emitManager("UnitRemoved", unit);
          return;
        }

        const wasLoaded = states.has(unit);
        states.set(unit, activeState);

        if (!wasLoaded) {
          emitManager("UnitNew", unit);
          return;
        }

        bus.emitSignal(
          null,
          unitPaths[unit],
          "org.freedesktop.DBus.Properties",
          "PropertiesChanged",
          new GLib.Variant("(sa{sv}as)", [
            unitInterface.name,
            { ActiveState: new GLib.Variant("s", activeState) },
            [],
          ]),
        );
      }),
  };
});
