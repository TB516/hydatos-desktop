// A stand-in tray app and a stand-in tray watcher from another shell, on the test worker's
// private D-Bus. Real tray apps need a display and their own toolkits, so the app serves the
// parts of `org.kde.StatusNotifierItem` and `com.canonical.dbusmenu` the shell uses, and
// re-registers whenever a watcher starts, as real ones do. The watcher stands in for another
// shell's, listing apps by bus name alone, as some watchers do, and not tracking them leaving.

import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Queue } from "effect";
import { callDBus, nameOwnerChanged, subscribeDBusSignal } from "../../src/services/dbus/client.ts";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { watcherInterface } from "../../src/services/tray/watcher.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const WATCHER_BUS_NAME = watcherInterface.name;
const WATCHER_PATH = "/StatusNotifierWatcher";
const MENU_PATH = "/MenuBar";

const itemInterface = {
  name: "org.kde.StatusNotifierItem",
  methods: [
    {
      name: "Activate",
      args: [
        { name: "x", type: "i", direction: "in" },
        { name: "y", type: "i", direction: "in" },
      ],
    },
    {
      name: "SecondaryActivate",
      args: [
        { name: "x", type: "i", direction: "in" },
        { name: "y", type: "i", direction: "in" },
      ],
    },
  ],
  properties: [
    { name: "Id", type: "s", access: "read" },
    { name: "Title", type: "s", access: "read" },
    { name: "Status", type: "s", access: "read" },
    { name: "ItemIsMenu", type: "b", access: "read" },
    { name: "IconName", type: "s", access: "read" },
    { name: "IconThemePath", type: "s", access: "read" },
    { name: "IconPixmap", type: "a(iiay)", access: "read" },
    { name: "AttentionIconName", type: "s", access: "read" },
    { name: "AttentionIconPixmap", type: "a(iiay)", access: "read" },
    { name: "ToolTip", type: "(sa(iiay)ss)", access: "read" },
    { name: "Menu", type: "o", access: "read" },
  ],
  signals: [
    { name: "NewTitle", args: [] },
    { name: "NewIcon", args: [] },
    { name: "NewStatus", args: [{ name: "status", type: "s" }] },
  ],
} as const satisfies DBusInterfaceSpec;

const menuInterface = {
  name: "com.canonical.dbusmenu",
  methods: [
    {
      name: "GetLayout",
      args: [
        { name: "parentId", type: "i", direction: "in" },
        { name: "recursionDepth", type: "i", direction: "in" },
        { name: "propertyNames", type: "as", direction: "in" },
        { name: "revision", type: "u", direction: "out" },
        { name: "layout", type: "(ia{sv}av)", direction: "out" },
      ],
    },
    {
      name: "Event",
      args: [
        { name: "id", type: "i", direction: "in" },
        { name: "eventId", type: "s", direction: "in" },
        { name: "data", type: "v", direction: "in" },
        { name: "timestamp", type: "u", direction: "in" },
      ],
    },
    {
      name: "AboutToShow",
      args: [
        { name: "id", type: "i", direction: "in" },
        { name: "needUpdate", type: "b", direction: "out" },
      ],
    },
  ],
} as const satisfies DBusInterfaceSpec;

/** One icon size, as `TrayPixmap` has it. */
export type FakePixmap = {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
};

/** One entry of the stand-in app's menu, with dbusmenu's own property names. */
export type FakeMenuNode = {
  readonly id: number;
  readonly properties?: Record<string, GLib.Variant>;
  readonly children?: ReadonlyArray<FakeMenuNode>;
};

/** What the stand-in app shows, with the spec's property names. */
export type FakeTrayItemProperties = {
  readonly Id: string;
  readonly Title: string;
  readonly Status: "Passive" | "Active" | "NeedsAttention";
  readonly ItemIsMenu: boolean;
  readonly IconName: string;
  readonly IconThemePath: string;
  readonly IconPixmap: ReadonlyArray<FakePixmap>;
  readonly AttentionIconName: string;
  readonly AttentionIconPixmap: ReadonlyArray<FakePixmap>;
  readonly ToolTip: { readonly title: string; readonly description: string };
};

/** A call the shell made to the stand-in app. */
export type FakeTrayCall =
  | { readonly method: "Activate" | "SecondaryActivate"; readonly x: number; readonly y: number }
  | { readonly method: "AboutToShow"; readonly id: number }
  | { readonly method: "Event"; readonly id: number; readonly eventId: string };

/**
 * Starts the stand-in app for the scope on its own connection, serving `properties` and `menu`
 * at `objectPath` and registering with whichever watcher is running, then with each new one.
 * Ayatana apps register by object path, others by bus name. Closing the scope is like the app
 * quitting.
 */
export const fakeTrayApp = Effect.fn("fakeTrayApp")(function* (options: {
  readonly register: "bus-name" | "object-path";
  readonly objectPath: string;
  readonly properties: FakeTrayItemProperties;
  readonly menu?: ReadonlyArray<FakeMenuNode>;
}) {
  const bus = yield* privateBus;
  const busName = bus.getUniqueName();

  if (busName === null) {
    return yield* Effect.die(new Error("The stand-in tray app's connection has no bus name"));
  }

  let properties = options.properties;
  const calls = yield* Queue.unbounded<FakeTrayCall>();
  const root: FakeMenuNode = { id: 0, children: options.menu ?? [] };

  const emit = (signal: string, parameters: GLib.Variant | null) => {
    bus.emitSignal(null, options.objectPath, itemInterface.name, signal, parameters);
  };

  const activate =
    (method: "Activate" | "SecondaryActivate") =>
    (parameters: GLib.Variant, invocation: Gio.DBusMethodInvocation) => {
      const [x, y] = parameters.deepUnpack<"(ii)">();
      Queue.offerUnsafe(calls, { method, x, y });
      invocation.returnValue(null);
    };

  yield* exportDBusObject(
    bus,
    options.objectPath,
    itemInterface,
    { Activate: activate("Activate"), SecondaryActivate: activate("SecondaryActivate") },
    {
      get: (name) => {
        switch (name) {
          case "Id":
          case "Title":
          case "Status":
          case "IconName":
          case "IconThemePath":
          case "AttentionIconName":
            return new GLib.Variant("s", properties[name]);
          case "ItemIsMenu":
            return new GLib.Variant("b", properties.ItemIsMenu);
          case "IconPixmap":
          case "AttentionIconPixmap":
            return new GLib.Variant("a(iiay)", packPixmaps(properties[name]));
          case "ToolTip":
            return new GLib.Variant("(sa(iiay)ss)", [
              "",
              [],
              properties.ToolTip.title,
              properties.ToolTip.description,
            ]);
          case "Menu":
            return new GLib.Variant("o", options.menu === undefined ? "/" : MENU_PATH);
        }
      },
      set: () => {},
    },
  );

  yield* exportDBusObject(bus, MENU_PATH, menuInterface, {
    GetLayout: (parameters, invocation) => {
      const [parentId] = parameters.deepUnpack<"(iias)">();
      const parent = findMenuNode(root, parentId);

      if (parent === undefined) {
        invocation.returnDbusError("org.freedesktop.DBus.Error.InvalidArgs", "No such entry");
        return;
      }

      invocation.returnValue(
        GLib.Variant.newTuple([new GLib.Variant("u", 1), packMenuNode(parent)]),
      );
    },
    Event: (parameters, invocation) => {
      const [id, eventId] = parameters.deepUnpack<"(isvu)">();
      Queue.offerUnsafe(calls, { method: "Event", id, eventId });
      invocation.returnValue(null);
    },
    AboutToShow: (parameters, invocation) => {
      const [id] = parameters.deepUnpack<"(i)">();
      Queue.offerUnsafe(calls, { method: "AboutToShow", id });
      invocation.returnValue(new GLib.Variant("(b)", [false]));
    },
  });

  const register = callDBus(bus, {
    busName: WATCHER_BUS_NAME,
    objectPath: WATCHER_PATH,
    interfaceName: WATCHER_BUS_NAME,
    method: "RegisterStatusNotifierItem",
    parameters: new GLib.Variant("(s)", [
      options.register === "bus-name" ? busName : options.objectPath,
    ]),
  }).pipe(Effect.ignore);

  // Registers outside the signal handler, once per burst of new watchers.
  const watcherStarted = yield* Queue.sliding<void>(1);
  yield* subscribeDBusSignal(bus, nameOwnerChanged(WATCHER_BUS_NAME), (parameters) => {
    const [, , newOwner] = parameters.deepUnpack<"(sss)">();

    if (newOwner !== "") {
      Queue.offerUnsafe(watcherStarted, undefined);
    }
  });
  yield* Queue.take(watcherStarted).pipe(
    Effect.andThen(register),
    Effect.forever,
    Effect.forkScoped,
  );
  yield* register;

  return {
    /** The app's unique name on the bus. */
    busName,
    /** The next call the shell made to the app, in the order they came. */
    nextCall: Queue.take(calls).pipe(Effect.timeout("5 seconds")),
    /** Changes some of what the app shows and sends the change signal for each. */
    update: (changes: Partial<FakeTrayItemProperties>) =>
      Effect.sync(() => {
        properties = { ...properties, ...changes };

        if (changes.Title !== undefined) {
          emit("NewTitle", null);
        }

        if (changes.IconName !== undefined || changes.IconPixmap !== undefined) {
          emit("NewIcon", null);
        }

        if (changes.Status !== undefined) {
          emit("NewStatus", new GLib.Variant("(s)", [changes.Status]));
        }
      }),
  };
});

/**
 * Starts the stand-in watcher from another shell for the scope, owning the watcher's name on
 * its own connection. Returns the hosts that registered with it, in order.
 */
export const fakeExternalWatcher = Effect.fn("fakeExternalWatcher")(function* () {
  const bus = yield* privateBus;
  const items: Array<string> = [];
  const hosts = yield* Queue.unbounded<string>();

  yield* exportDBusObject(
    bus,
    WATCHER_PATH,
    watcherInterface,
    {
      RegisterStatusNotifierItem: (parameters, invocation) => {
        const [service] = parameters.getChildValue(0).getString();
        const entry = service.startsWith("/") ? `${invocation.getSender()}${service}` : service;
        items.push(entry);
        invocation.returnValue(null);
        bus.emitSignal(
          null,
          WATCHER_PATH,
          WATCHER_BUS_NAME,
          "StatusNotifierItemRegistered",
          new GLib.Variant("(s)", [entry]),
        );
      },
      RegisterStatusNotifierHost: (parameters, invocation) => {
        Queue.offerUnsafe(hosts, parameters.getChildValue(0).getString()[0]);
        invocation.returnValue(null);
      },
    },
    {
      get: (name) => {
        switch (name) {
          case "RegisteredStatusNotifierItems":
            return new GLib.Variant("as", items);
          case "IsStatusNotifierHostRegistered":
            return new GLib.Variant("b", true);
          case "ProtocolVersion":
            return new GLib.Variant("i", 0);
        }
      },
      set: () => {},
    },
  );

  yield* ownBusName(bus, WATCHER_BUS_NAME);

  return {
    /** The next host name that registered with the watcher. */
    nextHost: Queue.take(hosts).pipe(Effect.timeout("5 seconds")),
  };
});

function packPixmaps(pixmaps: ReadonlyArray<FakePixmap>): Array<[number, number, Uint8Array]> {
  return pixmaps.map((pixmap) => [pixmap.width, pixmap.height, pixmap.bytes]);
}

function packMenuNode(node: FakeMenuNode): GLib.Variant {
  return new GLib.Variant("(ia{sv}av)", [
    node.id,
    node.properties ?? {},
    (node.children ?? []).map(packMenuNode),
  ]);
}

function findMenuNode(node: FakeMenuNode, id: number): FakeMenuNode | undefined {
  if (node.id === id) {
    return node;
  }

  for (const child of node.children ?? []) {
    const found = findMenuNode(child, id);

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}
