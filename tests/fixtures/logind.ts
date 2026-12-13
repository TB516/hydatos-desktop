// A stand-in systemd-logind on the test worker's private D-Bus: the Manager's `BlockInhibited`
// property, `Inhibit` delay locks, `PrepareForSleep`, and the user's display session with its
// `LockedHint`.

import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, SubscriptionRef } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { join } from "node:path";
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
  methods: [
    {
      name: "Inhibit",
      args: [
        { name: "what", type: "s", direction: "in" },
        { name: "who", type: "s", direction: "in" },
        { name: "why", type: "s", direction: "in" },
        { name: "mode", type: "s", direction: "in" },
        { name: "pipe_fd", type: "h", direction: "out" },
      ],
    },
  ],
  properties: [{ name: "BlockInhibited", type: "s", access: "read" }],
  signals: [{ name: "PrepareForSleep", args: [{ name: "start", type: "b" }] }],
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

/** One inhibitor lock taken from `fakeLogind`. */
export type RecordedInhibitor = {
  readonly what: string;
  readonly who: string;
  readonly why: string;
  readonly mode: string;
};

/**
 * Starts the stand-in Manager for the scope with `blockInhibited`, owning logind's bus name on
 * its own connection. Returns ways to change it, sending the new value along or only saying
 * it's out of date, plus `Inhibit` tracking and `prepareForSleep`.
 */
export const fakeLogind = Effect.fn("fakeLogind")(function* (options: {
  readonly blockInhibited: string;
  readonly lockedHint?: boolean;
}) {
  const bus = yield* privateBus;
  let blockInhibited = options.blockInhibited;
  let lockedHint = options.lockedHint ?? false;
  const inhibitors: Array<RecordedInhibitor> = [];
  const activeInhibitors = yield* SubscriptionRef.make(0);
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());

  // Uses a local Unix socket pair so the server sees the exact moment the caller closes its FD.
  const socketDir = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync("/tmp/hydatos-logind-")),
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );
  const socketPath = join(socketDir, "inhibit.sock");
  const serverSockets = new Set<Socket>();

  yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<ReturnType<typeof createServer>>((resolve, reject) => {
          const server = createServer((socket) => {
            serverSockets.add(socket);
            runSync(SubscriptionRef.update(activeInhibitors, (count) => count + 1));
            socket.resume();
            socket.on("close", () => {
              serverSockets.delete(socket);
              runSync(SubscriptionRef.update(activeInhibitors, (count) => Math.max(0, count - 1)));
            });
          });
          server.once("error", reject);
          server.listen(socketPath, () => resolve(server));
        }),
    ),
    (server) =>
      Effect.sync(() => {
        for (const socket of serverSockets) {
          socket.destroy();
        }

        server.close();
      }),
  );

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
    {
      Inhibit: (parameters, invocation) => {
        const [what, who, why, mode] = parameters.deepUnpack<"(ssss)">();
        inhibitors.push({ what, who, why, mode });

        const client = Gio.Socket.new(
          Gio.SocketFamily.UNIX,
          Gio.SocketType.STREAM,
          Gio.SocketProtocol.DEFAULT,
        );
        client.connect(Gio.UnixSocketAddress.new(socketPath), null);
        const fdList = Gio.UnixFDList.new();
        const index = fdList.append(client.getFd());
        invocation.returnValueWithUnixFdList(new GLib.Variant("(h)", [index]), fdList);
        client.close();
      },
    },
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
    /** Emits `PrepareForSleep` on the Manager interface. */
    prepareForSleep: (start: boolean) =>
      Effect.sync(() => {
        bus.emitSignal(
          null,
          MANAGER_PATH,
          managerInterface.name,
          "PrepareForSleep",
          new GLib.Variant("(b)", [start]),
        );
      }),
    /** The display session's `LockedHint`, as last set. */
    lockedHint: Effect.sync(() => lockedHint),
    /** Every `Inhibit` call received so far. */
    inhibitors: Effect.sync(() => [...inhibitors]),
    /** Stream of currently open inhibitor file descriptor counts. */
    activeInhibitors: SubscriptionRef.changes(activeInhibitors),
  };
});
