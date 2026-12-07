// A stand-in AccountsService on the test worker's private D-Bus, serving the user list and the
// user properties the greeter reads.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const accountsInterface = {
  name: "org.freedesktop.Accounts",
  methods: [{ name: "ListCachedUsers", args: [{ name: "users", type: "ao", direction: "out" }] }],
} as const satisfies DBusInterfaceSpec;

const userInterface = {
  name: "org.freedesktop.Accounts.User",
  methods: [],
  properties: [
    { name: "UserName", type: "s", access: "read" },
    { name: "RealName", type: "s", access: "read" },
    { name: "IconFile", type: "s", access: "read" },
    { name: "SystemAccount", type: "b", access: "read" },
  ],
} as const satisfies DBusInterfaceSpec;

/** One account the stand-in lists. */
export type FakeAccount = {
  readonly userName: string;
  readonly realName: string;
  readonly iconFile: string;
  readonly systemAccount: boolean;
};

/** Starts the stand-in for the scope, listing `accounts`, owning AccountsService's bus name. */
export const fakeAccountsService = Effect.fn("fakeAccountsService")(function* (
  accounts: ReadonlyArray<FakeAccount>,
) {
  const bus = yield* privateBus;
  const paths = accounts.map((_, index) => `/org/freedesktop/Accounts/User${1000 + index}`);

  yield* exportDBusObject(bus, "/org/freedesktop/Accounts", accountsInterface, {
    ListCachedUsers: (_parameters, invocation) => {
      invocation.returnValue(new GLib.Variant("(ao)", [paths]));
    },
  });

  for (const [index, account] of accounts.entries()) {
    yield* exportDBusObject(
      bus,
      paths[index] ?? "",
      userInterface,
      {},
      {
        get: (name) => {
          switch (name) {
            case "UserName":
              return new GLib.Variant("s", account.userName);
            case "RealName":
              return new GLib.Variant("s", account.realName);
            case "IconFile":
              return new GLib.Variant("s", account.iconFile);
            case "SystemAccount":
              return new GLib.Variant("b", account.systemAccount);
          }
        },
        set: () => {},
      },
    );
  }

  yield* ownBusName(bus, "org.freedesktop.Accounts");
});
