import { expect, it } from "@effect/vitest";
import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Exit, Schedule, Scope } from "effect";
import { privateBus } from "../../../tests/fixtures/dbus.ts";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import type { NextState } from "../../../tests/fixtures/streams.ts";
import { fakeExternalWatcher, fakeTrayApp } from "../../../tests/fixtures/tray.ts";
import type { FakeMenuNode, FakeTrayItemProperties } from "../../../tests/fixtures/tray.ts";
import { callDBus } from "../dbus/client.ts";
import { Tray } from "./tray.ts";
import type { TrayItem, TrayMenuItem } from "./tray.ts";

const pixmap = { width: 2, height: 1, bytes: new Uint8Array([255, 0, 0, 255, 255, 255, 0, 0]) };
const attentionPixmap = { width: 1, height: 1, bytes: new Uint8Array([255, 255, 0, 0]) };

const chat: FakeTrayItemProperties = {
  Id: "chat",
  Title: "Chat",
  Status: "Active",
  ItemIsMenu: false,
  IconName: "chat-symbolic",
  IconThemePath: "/opt/chat/icons",
  IconPixmap: [pixmap],
  AttentionIconName: "chat-unread-symbolic",
  AttentionIconPixmap: [attentionPixmap],
  ToolTip: { title: "Chat", description: "2 unread messages" },
};

/**
 * Runs `use` against a Tray service on its own connection to the worker's private bus, with a
 * way to wait for its next item list that matches a predicate. The connections close and give
 * up their bus names with the test's scope, even when it times out.
 */
function withTray<A, E>(
  use: (
    tray: Tray["Service"],
    nextItems: NextState<ReadonlyArray<TrayItem>>,
    bus: Gio.DBusConnection,
  ) => Effect.Effect<A, E, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const bus = yield* privateBus;

    return yield* Effect.gen(function* () {
      const tray = yield* Tray;
      const nextItems = yield* watchStates(tray.items);
      return yield* use(tray, nextItems, bus);
    }).pipe(Effect.provide(Tray.layerOn(bus)));
  });
}

/** Reads one of the watcher's properties from `bus`, as another tray host would. */
function readWatcher(bus: Gio.DBusConnection, property: string) {
  return callDBus(bus, {
    busName: "org.kde.StatusNotifierWatcher",
    objectPath: "/StatusNotifierWatcher",
    interfaceName: "org.freedesktop.DBus.Properties",
    method: "Get",
    parameters: new GLib.Variant("(ss)", ["org.kde.StatusNotifierWatcher", property]),
    replyType: "(v)",
  }).pipe(Effect.map((reply) => reply.getChildValue(0).recursiveUnpack()));
}

it.live("serves the watcher and reads an app that registers with it by bus name", () =>
  withTray((_tray, nextItems) =>
    Effect.gen(function* () {
      const app = yield* fakeTrayApp({
        register: "bus-name",
        objectPath: "/StatusNotifierItem",
        properties: chat,
        menu: [],
      });
      const items = yield* nextItems((items) => items.length === 1);
      const otherHost = yield* privateBus;

      expect(items).toEqual([
        {
          key: `${app.busName}/StatusNotifierItem`,
          busName: app.busName,
          objectPath: "/StatusNotifierItem",
          id: "chat",
          title: "Chat",
          tooltipTitle: "Chat",
          tooltipDescription: "2 unread messages",
          status: "active",
          itemIsMenu: false,
          iconName: "chat-symbolic",
          iconThemePath: "/opt/chat/icons",
          iconPixmaps: [pixmap],
          menuPath: "/MenuBar",
        },
      ]);
      expect(yield* readWatcher(otherHost, "RegisteredStatusNotifierItems")).toEqual([
        `${app.busName}/StatusNotifierItem`,
      ]);
      expect(yield* readWatcher(otherHost, "IsStatusNotifierHostRegistered")).toBe(true);
      expect(yield* readWatcher(otherHost, "ProtocolVersion")).toBe(0);
    }),
  ),
);

it.live("follows an app registered by object path, using its attention icon when it asks", () =>
  withTray((tray, nextItems) =>
    Effect.gen(function* () {
      const app = yield* fakeTrayApp({
        register: "object-path",
        objectPath: "/org/ayatana/NotificationItem/chat",
        properties: { ...chat, Title: "", Status: "NeedsAttention" },
      });
      const [attention] = yield* nextItems((items) => items.length === 1);
      const noMenu = yield* tray.readMenu(attention?.key ?? "").pipe(Effect.flip);

      yield* app.update({ Status: "Active" });
      const [active] = yield* nextItems((items) => items[0]?.status === "active");

      yield* app.update({ IconName: "chat-away-symbolic" });
      const [icon] = yield* nextItems((items) => items[0]?.iconName === "chat-away-symbolic");

      yield* app.update({ Title: "Chat (away)" });
      const [title] = yield* nextItems((items) => items[0]?.title === "Chat (away)");

      yield* app.update({ Status: "Passive" });
      const [passive] = yield* nextItems((items) => items[0]?.status === "passive");

      expect(attention).toEqual(
        expect.objectContaining({
          key: `${app.busName}/org/ayatana/NotificationItem/chat`,
          objectPath: "/org/ayatana/NotificationItem/chat",
          title: "chat",
          status: "needs-attention",
          iconName: "chat-unread-symbolic",
          iconPixmaps: [attentionPixmap],
          menuPath: null,
        }),
      );
      expect(noMenu._tag).toBe("TrayCallFailed");
      expect(active).toEqual(
        expect.objectContaining({ iconName: "chat-symbolic", iconPixmaps: [pixmap] }),
      );
      expect(icon?.status).toBe("active");
      expect(title?.iconName).toBe("chat-away-symbolic");
      expect(passive?.title).toBe("Chat (away)");
    }),
  ),
);

it.live("drops an app when it leaves the bus", () =>
  withTray((_tray, nextItems) =>
    Effect.gen(function* () {
      // A child of the test's scope, so the app still quits if the test fails before then.
      const chatScope = yield* Scope.fork(yield* Scope.Scope);
      yield* fakeTrayApp({
        register: "bus-name",
        objectPath: "/StatusNotifierItem",
        properties: chat,
      }).pipe(Scope.provide(chatScope));
      yield* fakeTrayApp({
        register: "object-path",
        objectPath: "/org/ayatana/NotificationItem/music",
        properties: { ...chat, Id: "music", Title: "Music" },
      });
      yield* nextItems((items) => items.length === 2);

      yield* Scope.close(chatScope, Exit.void);
      const after = yield* nextItems((items) => items.length === 1);

      expect(after.map((item) => item.id)).toEqual(["music"]);
    }),
  ),
);

it.live("rejects registrations that are neither a bus name nor an object path", () =>
  withTray((_tray, nextItems) =>
    Effect.gen(function* () {
      const app = yield* fakeTrayApp({
        register: "bus-name",
        objectPath: "/StatusNotifierItem",
        properties: chat,
      });
      yield* nextItems((items) => items.length === 1);
      const otherApp = yield* privateBus;

      const errors = yield* Effect.forEach(["", "not a valid name", "/not//a/path"], (service) =>
        callDBus(otherApp, {
          busName: "org.kde.StatusNotifierWatcher",
          objectPath: "/StatusNotifierWatcher",
          interfaceName: "org.kde.StatusNotifierWatcher",
          method: "RegisterStatusNotifierItem",
          parameters: new GLib.Variant("(s)", [service]),
        }).pipe(Effect.flip),
      );

      expect(errors.map((error) => error.message)).toEqual([
        expect.stringContaining("org.freedesktop.DBus.Error.InvalidArgs"),
        expect.stringContaining("org.freedesktop.DBus.Error.InvalidArgs"),
        expect.stringContaining("org.freedesktop.DBus.Error.InvalidArgs"),
      ]);
      expect(yield* readWatcher(otherApp, "RegisteredStatusNotifierItems")).toEqual([
        `${app.busName}/StatusNotifierItem`,
      ]);
    }),
  ),
);

it.live("registers as a host with another shell's watcher and takes over when it exits", () =>
  Effect.gen(function* () {
    // A child of the test's scope, so the watcher still stops if the test fails before then.
    const watcherScope = yield* Scope.fork(yield* Scope.Scope);
    const watcher = yield* fakeExternalWatcher().pipe(Scope.provide(watcherScope));

    yield* withTray((_tray, nextItems, bus) =>
      Effect.gen(function* () {
        const host = yield* watcher.nextHost;
        const app = yield* fakeTrayApp({
          register: "bus-name",
          objectPath: "/StatusNotifierItem",
          properties: chat,
        });
        const [external] = yield* nextItems((items) => items.length === 1);

        yield* Scope.close(watcherScope, Exit.void);
        const registered = yield* readWatcher(bus, "RegisteredStatusNotifierItems").pipe(
          Effect.repeat({
            until: (items) => Array.isArray(items) && items.length === 1,
            schedule: Schedule.spaced("50 millis"),
          }),
          Effect.timeout("5 seconds"),
        );
        const owner = yield* callDBus(bus, {
          busName: "org.freedesktop.DBus",
          objectPath: "/org/freedesktop/DBus",
          interfaceName: "org.freedesktop.DBus",
          method: "GetNameOwner",
          parameters: new GLib.Variant("(s)", ["org.kde.StatusNotifierWatcher"]),
          replyType: "(s)",
        });

        // The subscription from before the takeover follows the app and new ones through it.
        yield* app.update({ Title: "Chat (taken over)" });
        const [updated] = yield* nextItems((items) => items[0]?.title === "Chat (taken over)");
        yield* fakeTrayApp({
          register: "object-path",
          objectPath: "/org/ayatana/NotificationItem/music",
          properties: { ...chat, Id: "music", Title: "Music" },
        });
        const after = yield* nextItems((items) => items.length === 2);

        expect(host).toMatch(/^org\.kde\.StatusNotifierHost-\d+$/);
        // The other watcher lists the app by bus name alone, which means the default path.
        expect(external?.key).toBe(`${app.busName}/StatusNotifierItem`);
        expect(owner.getChildValue(0).getString()[0]).toBe(bus.getUniqueName());
        expect(registered).toEqual([`${app.busName}/StatusNotifierItem`]);
        expect(yield* readWatcher(bus, "IsStatusNotifierHostRegistered")).toBe(true);
        expect(updated).toEqual({ ...external, title: "Chat (taken over)" });
        expect(after.map((item) => item.id)).toEqual(["chat", "music"]);
      }),
    );
  }),
);

const variant = {
  s: (value: string) => new GLib.Variant("s", value),
  b: (value: boolean) => new GLib.Variant("b", value),
  i: (value: number) => new GLib.Variant("i", value),
};
const separator = (id: number): FakeMenuNode => ({
  id,
  properties: { type: variant.s("separator") },
});
const iconPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const menu: ReadonlyArray<FakeMenuNode> = [
  separator(1),
  { id: 2, properties: { label: variant.s("_Open"), "icon-name": variant.s("document-open") } },
  { id: 3, properties: { label: variant.s("Save __As…"), enabled: variant.b(false) } },
  separator(4),
  { id: 5, properties: { label: variant.s("Hidden"), visible: variant.b(false) } },
  separator(6),
  {
    id: 7,
    properties: {
      label: variant.s("_Mute"),
      "toggle-type": variant.s("checkmark"),
      "toggle-state": variant.i(1),
    },
  },
  {
    id: 8,
    properties: {
      label: variant.s("Online"),
      "toggle-type": variant.s("radio"),
      "toggle-state": variant.i(0),
    },
  },
  {
    id: 9,
    properties: {
      label: variant.s("Away"),
      "toggle-type": variant.s("radio"),
      "toggle-state": variant.i(-1),
    },
  },
  {
    id: 10,
    properties: { label: variant.s("_Recent"), "children-display": variant.s("submenu") },
    children: [
      separator(11),
      {
        id: 12,
        properties: { label: variant.s("notes.txt"), "icon-data": new GLib.Variant("ay", iconPng) },
      },
      separator(13),
      separator(14),
      { id: 15, properties: { label: variant.s("todo.txt") } },
      separator(16),
    ],
  },
  separator(17),
  { id: 18, properties: { label: variant.s("Quit"), visible: variant.b(false) } },
];

function menuEntry(id: number, label: string, details: Partial<TrayMenuItem> = {}): TrayMenuItem {
  return {
    id,
    kind: "standard",
    label,
    enabled: true,
    iconName: null,
    iconData: null,
    toggleType: null,
    toggleState: null,
    hasSubmenu: false,
    children: [],
    ...details,
  };
}

const recent = [
  menuEntry(12, "notes.txt", { iconData: iconPng }),
  menuEntry(13, "", { kind: "separator" }),
  menuEntry(15, "todo.txt"),
];

it.live("clicks items and reads, opens and clicks their menus", () =>
  withTray((tray) =>
    Effect.gen(function* () {
      const app = yield* fakeTrayApp({
        register: "bus-name",
        objectPath: "/StatusNotifierItem",
        properties: chat,
        menu,
      });
      const key = `${app.busName}/StatusNotifierItem`;

      yield* tray.activate(key, 10, 20);
      const activated = yield* app.nextCall;
      yield* tray.secondaryActivate(key, 5.6, 7.2);
      const secondaryActivated = yield* app.nextCall;

      const items = yield* tray.readMenu(key);
      const preparedMenu = yield* app.nextCall;
      const submenu = yield* tray.openSubmenu(key, 10);
      const preparedSubmenu = yield* app.nextCall;

      yield* tray.triggerMenuItem(key, 15);
      const clicked = yield* app.nextCall;

      expect(activated).toEqual({ method: "Activate", x: 10, y: 20 });
      expect(secondaryActivated).toEqual({ method: "SecondaryActivate", x: 6, y: 7 });
      expect(preparedMenu).toEqual({ method: "AboutToShow", id: 0 });
      expect(items).toEqual([
        menuEntry(2, "Open", { iconName: "document-open" }),
        menuEntry(3, "Save _As…", { enabled: false }),
        menuEntry(4, "", { kind: "separator" }),
        menuEntry(7, "Mute", { toggleType: "checkmark", toggleState: "on" }),
        menuEntry(8, "Online", { toggleType: "radio", toggleState: "off" }),
        menuEntry(9, "Away", { toggleType: "radio", toggleState: "indeterminate" }),
        menuEntry(10, "Recent", { hasSubmenu: true, children: recent }),
      ]);
      expect(preparedSubmenu).toEqual({ method: "AboutToShow", id: 10 });
      expect(submenu).toEqual(recent);
      expect(clicked).toEqual({ method: "Event", id: 15, eventId: "clicked" });
    }),
  ),
);
