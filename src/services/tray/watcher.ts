import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { nameOwnerChanged, subscribeDBusSignal } from "../dbus/client.ts";
import { exportDBusObject } from "../dbus/server.ts";
import type { DBusInterfaceSpec } from "../dbus/server.ts";
import { itemAddress, itemKey } from "./parse.ts";

export const WATCHER_BUS_NAME = "org.kde.StatusNotifierWatcher";
export const WATCHER_PATH = "/StatusNotifierWatcher";

/** The `org.kde.StatusNotifierWatcher` the shell serves while no other shell does. */
export const watcherInterface = {
  name: WATCHER_BUS_NAME,
  methods: [
    {
      name: "RegisterStatusNotifierItem",
      args: [{ name: "service", type: "s", direction: "in" }],
    },
    {
      name: "RegisterStatusNotifierHost",
      args: [{ name: "service", type: "s", direction: "in" }],
    },
  ],
  properties: [
    { name: "RegisteredStatusNotifierItems", type: "as", access: "read" },
    { name: "IsStatusNotifierHostRegistered", type: "b", access: "read" },
    { name: "ProtocolVersion", type: "i", access: "read" },
  ],
  signals: [
    { name: "StatusNotifierItemRegistered", args: [{ name: "service", type: "s" }] },
    { name: "StatusNotifierItemUnregistered", args: [{ name: "service", type: "s" }] },
    { name: "StatusNotifierHostRegistered", args: [] },
  ],
} as const satisfies DBusInterfaceSpec;

/**
 * Serves `org.kde.StatusNotifierWatcher` for the scope. It asks for the name without replacing
 * anyone, so while another shell has it the bus keeps the request queued, and hands it over when
 * that shell exits. Apps re-register with the new watcher then, as the spec asks them to.
 */
export const serveWatcher = Effect.fnUntraced(function* (bus: Gio.DBusConnection) {
  // Each entry with the connection that registered it, which may not own the entry's bus name.
  const items: Array<{ readonly entry: string; readonly owner: string | null }> = [];
  const hosts = new Set<string>();

  const emit = (signal: string, parameters: GLib.Variant | null) => {
    bus.emitSignal(null, WATCHER_PATH, WATCHER_BUS_NAME, signal, parameters);
  };

  // Apps don't unregister, they leave the bus.
  yield* subscribeDBusSignal(bus, nameOwnerChanged(null), (parameters) => {
    const [name, , newOwner] = parameters.deepUnpack<"(sss)">();

    if (newOwner !== "") {
      return;
    }

    hosts.delete(name);

    for (const item of items.filter(
      (item) => itemAddress(item.entry).busName === name || item.owner === name,
    )) {
      items.splice(items.indexOf(item), 1);
      emit("StatusNotifierItemUnregistered", new GLib.Variant("(s)", [item.entry]));
    }
  });

  yield* exportDBusObject(
    bus,
    WATCHER_PATH,
    watcherInterface,
    {
      RegisterStatusNotifierItem: (parameters, invocation) => {
        const [service] = parameters.getChildValue(0).getString();
        const sender = invocation.getSender();

        // Ayatana apps send their object path, others their bus name.
        const byPath = service.startsWith("/");
        const valid = byPath
          ? sender !== null && GLib.Variant.isObjectPath(service)
          : Gio.dbusIsName(service);

        if (!valid) {
          invocation.returnDbusError(
            "org.freedesktop.DBus.Error.InvalidArgs",
            `"${service}" is neither a bus name nor an object path`,
          );
          return;
        }

        const entry = byPath ? `${sender}${service}` : itemKey(service);
        invocation.returnValue(null);

        if (!items.some((item) => item.entry === entry)) {
          items.push({ entry, owner: sender });
          emit("StatusNotifierItemRegistered", new GLib.Variant("(s)", [entry]));
        }
      },
      RegisterStatusNotifierHost: (parameters, invocation) => {
        const [service] = parameters.getChildValue(0).getString();
        hosts.add(service);
        invocation.returnValue(null);
        emit("StatusNotifierHostRegistered", null);
      },
    },
    {
      get: (name) => {
        switch (name) {
          case "RegisteredStatusNotifierItems":
            return new GLib.Variant(
              "as",
              items.map((item) => item.entry),
            );
          case "IsStatusNotifierHostRegistered":
            return new GLib.Variant("b", hosts.size > 0);
          case "ProtocolVersion":
            return new GLib.Variant("i", 0);
        }
      },
      set: () => {},
    },
  );

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Gio.busOwnNameOnConnection(bus, WATCHER_BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null),
    ),
    (ownerId) => Effect.sync(() => Gio.busUnownName(ownerId)),
  );
});
