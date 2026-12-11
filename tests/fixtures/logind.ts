// A stand-in systemd-logind on the test worker's private D-Bus: the Manager's `BlockInhibited`
// property the shell follows, with logind's change signal in both forms, and the user's display
// session with its `LockedHint`.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const MANAGER_PATH = "/org/freedesktop/login1";
const USER_PATH = "/org/freedesktop/login1/user/self";
const SESSION_ID = "1";
// logind escapes the session ID's first character, `1`, as `_31`.
const SESSION_PATH = "/org/freedesktop/login1/session/_31";

const managerInterface = {
  name: "org.freedesktop.login1.Manager",
  methods: [],
  properties: [{ name: "BlockInhibited", type: "s", access: "read" }],
} as const satisfies DBusInterfaceSpec;

const userInterface = {
  name: "org.freedesktop.login1.User",
  methods: [],
  properties: [{ name: "Display", type: "(so)", access: "read" }],
} as const satisfies DBusInterfaceSpec;

const sessionInterface = {
  name: "org.freedesktop.login1.Session",
  methods: [{ name: "SetLockedHint", args: [{ name: "locked", type: "b", direction: "in" }] }],
  properties: [{ name: "LockedHint", type: "b", access: "read" }],
} as const satisfies DBusInterfaceSpec;

/**
 * Starts the stand-in Manager for the scope with `blockInhibited`, owning logind's bus name on
 * its own connection. Returns ways to change it, sending the new value along or only saying
 * it's out of date.
 */
export const fakeLogind = Effect.fn("fakeLogind")(function* (options: {
  readonly blockInhibited: string;
  readonly lockedHint?: boolean;
}) {
  const bus = yield* privateBus;
  let blockInhibited = options.blockInhibited;
  let lockedHint = options.lockedHint ?? false;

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

  yield* exportDBusObject(
    bus,
    USER_PATH,
    userInterface,
    {},
    {
      get: () => new GLib.Variant("(so)", [SESSION_ID, SESSION_PATH]),
      set: () => {},
    },
  );

  yield* exportDBusObject(
    bus,
    SESSION_PATH,
    sessionInterface,
    {
      SetLockedHint: (parameters, invocation) => {
        lockedHint = parameters.getChildValue(0).getBoolean();
        invocation.returnValue(null);
      },
    },
    {
      get: () => new GLib.Variant("b", lockedHint),
      set: () => {},
    },
  );

  yield* ownBusName(bus, "org.freedesktop.login1");

  return {
    /** Changes `BlockInhibited`, sending the new value in the signal. */
    change: (value: string) => Effect.sync(() => changeTo(value, true)),
    /** Changes `BlockInhibited`, only invalidating it in the signal, so it has to be read. */
    invalidate: (value: string) => Effect.sync(() => changeTo(value, false)),
    /** The display session's `LockedHint`, as last set. */
    lockedHint: Effect.sync(() => lockedHint),
  };
});
