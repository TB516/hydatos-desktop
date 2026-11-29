import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  RcRef,
  Schema,
  Scope,
  Stream,
} from "effect";
import {
  callDBus,
  type DBusInterfaceSpec,
  exportDBusObject,
  getSessionBus,
  nameOwnerChanged,
  propertiesChanged,
  subscribeDBusSignal,
} from "./dbus.ts";

const WATCHER_BUS_NAME = "org.kde.StatusNotifierWatcher";
const WATCHER_PATH = "/StatusNotifierWatcher";
const ITEM_INTERFACE = "org.kde.StatusNotifierItem";
const MENU_INTERFACE = "com.canonical.dbusmenu";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";
/** Where an item lives when it registers with only its bus name. */
const DEFAULT_ITEM_PATH = "/StatusNotifierItem";
/** How long a menu gets to prepare itself before it's read anyway. */
const MENU_PREPARE_TIMEOUT_MS = 1_000;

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

/** One icon size an app sent: ARGB32 pixels in network byte order, row by row. */
export type TrayPixmap = {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
};

/** Whether an item wants to be seen: `passive` ones can hide, `needs-attention` ones stand out. */
export type TrayItemStatus = "passive" | "active" | "needs-attention";

/** One app's tray icon, from its `org.kde.StatusNotifierItem`. */
export type TrayItem = {
  /** The item's bus name and object path together, which the controls take. */
  readonly key: string;
  readonly busName: string;
  readonly objectPath: string;
  readonly id: string;
  /** The app's name for the item, or its id when it has none. */
  readonly title: string;
  readonly tooltipTitle: string | null;
  readonly tooltipDescription: string | null;
  readonly status: TrayItemStatus;
  /** True when the item only has a menu, so clicking it should open the menu. */
  readonly itemIsMenu: boolean;
  /** A freedesktop icon name, the attention icon while the item needs attention. */
  readonly iconName: string | null;
  /** An extra folder to look `iconName` up in, for apps that ship their own icons. */
  readonly iconThemePath: string | null;
  /** The icon as pixels, in each size the app sent, for apps without an icon name. */
  readonly iconPixmaps: ReadonlyArray<TrayPixmap>;
  /** The item's `com.canonical.dbusmenu` object, or null without a menu. */
  readonly menuPath: string | null;
};

/** One entry in an item's menu, from its `com.canonical.dbusmenu` layout. */
export type TrayMenuItem = {
  readonly id: number;
  readonly kind: "standard" | "separator";
  /** The label with its mnemonic underscores removed. */
  readonly label: string;
  readonly enabled: boolean;
  readonly iconName: string | null;
  /** A PNG image of the icon, for entries without an icon name. */
  readonly iconData: Uint8Array | null;
  readonly toggleType: "checkmark" | "radio" | null;
  readonly toggleState: "off" | "on" | "indeterminate" | null;
  /** True when the entry opens a submenu, even if its children aren't loaded yet. */
  readonly hasSubmenu: boolean;
  readonly children: ReadonlyArray<TrayMenuItem>;
};

/** A tray app refused a click or a menu request, or isn't on the bus anymore. */
export class TrayCallFailed extends Schema.TaggedError<
  TrayCallFailed,
  { readonly brand: unique symbol }
>()("TrayCallFailed", {
  message: Schema.String,
}) {}

/** Reads one property, or undefined when it's missing or isn't the shape the spec gives it. */
function propertyOf<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  const decode = Schema.decodeUnknownOption(schema);
  return (value: unknown): S["Type"] | undefined => Option.getOrUndefined(decode(value));
}

const stringProperty = propertyOf(Schema.String);
const booleanProperty = propertyOf(Schema.Boolean);
const pixmapsProperty = propertyOf(
  Schema.Array(Schema.Tuple([Schema.Int, Schema.Int, Schema.Uint8Array])),
);
// Only the tooltip's text is shown, so its icon can be anything.
const tooltipProperty = propertyOf(
  Schema.Tuple([Schema.String, Schema.Unknown, Schema.String, Schema.String]),
);
const decodeProperties = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown));

/**
 * An item's properties. The spec makes every one optional, and apps leave out the ones they
 * don't use, or send some in the wrong shape, which reads as left out rather than losing the
 * whole item.
 */
type ItemProperties = {
  readonly Id: string | undefined;
  readonly Title: string | undefined;
  readonly Status: string | undefined;
  readonly ItemIsMenu: boolean | undefined;
  readonly IconName: string | undefined;
  readonly IconThemePath: string | undefined;
  readonly IconPixmap: ReadonlyArray<readonly [number, number, Uint8Array]> | undefined;
  readonly AttentionIconName: string | undefined;
  readonly AttentionIconPixmap: ReadonlyArray<readonly [number, number, Uint8Array]> | undefined;
  readonly ToolTip: readonly [string, unknown, string, string] | undefined;
  readonly Menu: string | undefined;
};

function itemProperties(properties: { readonly [name: string]: unknown }): ItemProperties {
  return {
    Id: stringProperty(properties["Id"]),
    Title: stringProperty(properties["Title"]),
    Status: stringProperty(properties["Status"]),
    ItemIsMenu: booleanProperty(properties["ItemIsMenu"]),
    IconName: stringProperty(properties["IconName"]),
    IconThemePath: stringProperty(properties["IconThemePath"]),
    IconPixmap: pixmapsProperty(properties["IconPixmap"]),
    AttentionIconName: stringProperty(properties["AttentionIconName"]),
    AttentionIconPixmap: pixmapsProperty(properties["AttentionIconPixmap"]),
    ToolTip: tooltipProperty(properties["ToolTip"]),
    Menu: stringProperty(properties["Menu"]),
  };
}

const MenuItemProperties = Schema.Struct({
  type: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
  visible: Schema.optional(Schema.Boolean),
  "icon-name": Schema.optional(Schema.String),
  "icon-data": Schema.optional(Schema.Uint8Array),
  "toggle-type": Schema.optional(Schema.String),
  "toggle-state": Schema.optional(Schema.Int),
  "children-display": Schema.optional(Schema.String),
});

/** One node of a `GetLayout` reply: its id, its properties and its child nodes. */
type MenuNode = readonly [
  id: number,
  properties: typeof MenuItemProperties.Type,
  children: ReadonlyArray<MenuNode>,
];
const MenuNode = Schema.Tuple([
  Schema.Int,
  MenuItemProperties,
  Schema.Array(Schema.suspend((): Schema.Codec<MenuNode> => MenuNode)),
]);

const decodeMenuLayout = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Int, MenuNode]));
const decodeStrings = Schema.decodeUnknownEffect(Schema.Array(Schema.String));
const decodeString = Schema.decodeUnknownEffect(Schema.String);

const makeTray = Effect.fnUntraced(function* (connect: Effect.Effect<Gio.DBusConnection | null>) {
  // The watcher and host run while anything follows the items, shared by every follower.
  const host = yield* RcRef.make({
    acquire: Effect.gen(function* () {
      const bus = yield* connect;

      if (bus !== null) {
        yield* serveWatcher(bus);
        yield* registerHost(bus);
      }

      return bus;
    }),
  });

  const requireBus = connect.pipe(
    Effect.flatMap(Effect.fromNullishOr),
    Effect.mapError(() => new TrayCallFailed({ message: "No session bus to reach tray apps on" })),
  );

  const call = Effect.fnUntraced(function* (
    target: { readonly busName: string; readonly objectPath: string },
    interfaceName: string,
    method: string,
    parameters: GLib.Variant,
    replyType?: string,
  ) {
    const bus = yield* requireBus;

    return yield* callDBus(bus, {
      ...target,
      interfaceName,
      method,
      parameters,
      ...(replyType === undefined ? {} : { replyType }),
    }).pipe(Effect.mapError((error) => new TrayCallFailed({ message: error.message })));
  });

  const menuOf = Effect.fnUntraced(function* (key: string) {
    const item = itemAddress(key);
    const reply = yield* call(
      item,
      PROPERTIES_INTERFACE,
      "Get",
      new GLib.Variant("(ss)", [ITEM_INTERFACE, "Menu"]),
      "(v)",
    );
    const menuPath = yield* decodeString(reply.getChildValue(0).recursiveUnpack()).pipe(
      Effect.mapError((error) => new TrayCallFailed({ message: error.message })),
    );

    if (menuPath === "" || menuPath === "/") {
      return yield* new TrayCallFailed({ message: `${key} has no menu` });
    }

    return { busName: item.busName, objectPath: menuPath };
  });

  /** The entries under `parentId`, after letting the app fill them in with `AboutToShow`. */
  const readLayout = Effect.fnUntraced(function* (key: string, parentId: number) {
    const menu = yield* menuOf(key);
    const bus = yield* requireBus;

    // Many apps have no `AboutToShow`, or don't answer it, and their menus are ready anyway.
    yield* callDBus(bus, {
      ...menu,
      interfaceName: MENU_INTERFACE,
      method: "AboutToShow",
      parameters: new GLib.Variant("(i)", [parentId]),
      timeoutMs: MENU_PREPARE_TIMEOUT_MS,
    }).pipe(Effect.ignore);

    const reply = yield* call(
      menu,
      MENU_INTERFACE,
      "GetLayout",
      new GLib.Variant("(iias)", [parentId, -1, []]),
      "(u(ia{sv}av))",
    );
    const [, [, , children]] = yield* decodeMenuLayout(reply.recursiveUnpack()).pipe(
      Effect.mapError((error) => new TrayCallFailed({ message: error.message })),
    );

    return menuItems(children);
  });

  const activateWith = (method: "Activate" | "SecondaryActivate") =>
    Effect.fn(`Tray.${method}`)(function* (key: string, x: number, y: number) {
      yield* call(
        itemAddress(key),
        ITEM_INTERFACE,
        method,
        new GLib.Variant("(ii)", [Math.round(x), Math.round(y)]),
      );
    });

  return Tray.of({
    items: Stream.unwrap(
      RcRef.get(host).pipe(
        Effect.map((bus) => (bus === null ? Stream.succeed([]) : watchItems(bus))),
      ),
    ),

    activate: activateWith("Activate"),

    secondaryActivate: activateWith("SecondaryActivate"),

    readMenu: Effect.fn("Tray.readMenu")(function* (key: string) {
      return yield* readLayout(key, 0);
    }),

    openSubmenu: Effect.fn("Tray.openSubmenu")(function* (key: string, menuItemId: number) {
      return yield* readLayout(key, menuItemId);
    }),

    triggerMenuItem: Effect.fn("Tray.triggerMenuItem")(function* (key: string, menuItemId: number) {
      const menu = yield* menuOf(key);
      // dbusmenu takes a 32-bit timestamp, which libdbusmenu-qt sends in seconds.
      const timestamp = Math.floor((yield* Clock.currentTimeMillis) / 1_000) % 2 ** 32;

      yield* call(
        menu,
        MENU_INTERFACE,
        "Event",
        new GLib.Variant("(isvu)", [menuItemId, "clicked", new GLib.Variant("s", ""), timestamp]),
      );
    }),
  });
});

/**
 * Tray icons from apps' `org.kde.StatusNotifierItem`s on the session bus, and their menus. While
 * `items` is followed, it serves `org.kde.StatusNotifierWatcher` while no other shell does, and
 * either way registers as a host with whichever watcher is running, so it shows the same icons
 * alongside another shell.
 */
export class Tray extends Context.Service<
  Tray,
  {
    /** Every registered item, in registration order, then the new list after every change. */
    readonly items: Stream.Stream<ReadonlyArray<TrayItem>>;
    /** Clicks the item with `key` at screen position `x`, `y`. */
    readonly activate: (key: string, x: number, y: number) => Effect.Effect<void, TrayCallFailed>;
    /** Middle-clicks the item with `key` at screen position `x`, `y`. */
    readonly secondaryActivate: (
      key: string,
      x: number,
      y: number,
    ) => Effect.Effect<void, TrayCallFailed>;
    /** The item's top-level menu, with hidden entries and extra separators left out. */
    readonly readMenu: (key: string) => Effect.Effect<ReadonlyArray<TrayMenuItem>, TrayCallFailed>;
    /** The entries of the submenu `menuItemId` in the item's menu, freshly read. */
    readonly openSubmenu: (
      key: string,
      menuItemId: number,
    ) => Effect.Effect<ReadonlyArray<TrayMenuItem>, TrayCallFailed>;
    /** Clicks the entry `menuItemId` in the item's menu. */
    readonly triggerMenuItem: (
      key: string,
      menuItemId: number,
    ) => Effect.Effect<void, TrayCallFailed>;
  }
>()("hydatos-shell/Tray") {
  /** Serves and reads tray icons on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(Tray, makeTray(Effect.succeed(bus)));
  }

  static readonly layer = Layer.effect(Tray, makeTray(getSessionBus));
}

/**
 * Serves `org.kde.StatusNotifierWatcher` for the scope. It asks for the name without replacing
 * anyone, so while another shell has it the bus keeps the request queued, and hands it over when
 * that shell exits. Apps re-register with the new watcher then, as the spec asks them to.
 */
const serveWatcher = Effect.fnUntraced(function* (bus: Gio.DBusConnection) {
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

/**
 * Owns this process's `org.kde.StatusNotifierHost-<pid>` name for the scope, and registers it
 * with the watcher now and whenever a new one starts, whether that's the shell's own or another
 * shell's. Some watchers only count a host whose name is on the bus.
 */
const registerHost = Effect.fnUntraced(function* (bus: Gio.DBusConnection) {
  const hostName = `org.kde.StatusNotifierHost-${process.pid}`;

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Gio.busOwnNameOnConnection(bus, hostName, Gio.BusNameOwnerFlags.NONE, null, null),
    ),
    (ownerId) => Effect.sync(() => Gio.busUnownName(ownerId)),
  );

  const register = callDBus(bus, {
    busName: WATCHER_BUS_NAME,
    objectPath: WATCHER_PATH,
    interfaceName: WATCHER_BUS_NAME,
    method: "RegisterStatusNotifierHost",
    parameters: new GLib.Variant("(s)", [hostName]),
  }).pipe(
    Effect.catch((error) =>
      Effect.logDebug("No tray watcher to register with yet", Cause.fail(error)),
    ),
  );

  yield* Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        yield* subscribeDBusSignal(bus, nameOwnerChanged(WATCHER_BUS_NAME), (parameters) => {
          const [, , newOwner] = parameters.deepUnpack<"(sss)">();

          if (newOwner !== "") {
            Queue.offerUnsafe(queue, undefined);
          }
        });

        Queue.offerUnsafe(queue, undefined);
      }),
    { bufferSize: 1, strategy: "sliding" },
  ).pipe(
    // Calls after the signal that ticked has finished, never inside it.
    Stream.runForEach(() => Effect.yieldNow.pipe(Effect.andThen(register))),
    Effect.forkScoped,
  );
});

/** A registered item being followed, until its scope closes, and its latest read if any. */
type TrackedItem = { readonly scope: Scope.Closeable; item: TrayItem | null };

/**
 * Follows the watcher's registered items, reading each one's properties when it registers and
 * after each of its change signals, and stops following an item when it unregisters.
 */
function watchItems(bus: Gio.DBusConnection): Stream.Stream<ReadonlyArray<TrayItem>> {
  return Stream.callback<ReadonlyArray<TrayItem>>(
    (output) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const tracked = new Map<string, TrackedItem>();
        let order: ReadonlyArray<string> = [];

        const publish = () => {
          Queue.offerUnsafe(
            output,
            order.flatMap((key) => {
              const item = tracked.get(key)?.item;
              return item === undefined || item === null ? [] : [item];
            }),
          );
        };

        const track = Effect.fnUntraced(function* (key: string) {
          const entry: TrackedItem = {
            scope: yield* Scope.fork(scope),
            item: null,
          };
          tracked.set(key, entry);

          yield* watchItem(bus, key).pipe(
            // Reads after the signal that ticked has finished, never inside it.
            Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readItem(bus, key)))),
            Stream.runForEach((item) =>
              Effect.sync(() => {
                entry.item = item;
                publish();
              }),
            ),
            Effect.forkIn(entry.scope),
          );
        });

        const follow = Effect.fnUntraced(function* (registered: ReadonlyArray<string>) {
          order = [...new Set(registered.map(itemKey))];

          for (const [key, entry] of tracked) {
            if (!order.includes(key)) {
              tracked.delete(key);
              yield* Scope.close(entry.scope, Exit.void);
            }
          }

          for (const key of order) {
            if (!tracked.has(key)) {
              yield* track(key);
            }
          }

          publish();
        });

        yield* watchWatcher(bus).pipe(
          Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readRegistered(bus)))),
          Stream.runForEach(follow),
          Effect.forkScoped,
        );
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/** Ticks now, when an item registers or unregisters, and when the watcher changes. */
function watchWatcher(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* subscribeDBusSignal(
          bus,
          {
            sender: WATCHER_BUS_NAME,
            interfaceName: WATCHER_BUS_NAME,
            member: null,
            objectPath: WATCHER_PATH,
          },
          tick,
        );
        yield* subscribeDBusSignal(bus, nameOwnerChanged(WATCHER_BUS_NAME), tick);

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/**
 * Ticks now and after each of the item's change signals: `NewTitle`, `NewIcon`,
 * `NewAttentionIcon`, `NewToolTip`, `NewStatus` and the rest, or a `PropertiesChanged`.
 */
function watchItem(bus: Gio.DBusConnection, key: string): Stream.Stream<void> {
  const { busName, objectPath } = itemAddress(key);

  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* subscribeDBusSignal(
          bus,
          { sender: busName, interfaceName: ITEM_INTERFACE, member: null, objectPath },
          tick,
        );
        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(busName, objectPath, ITEM_INTERFACE),
          tick,
        );

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/** The watcher's registered items, or none while there's no watcher. */
function readRegistered(bus: Gio.DBusConnection): Effect.Effect<ReadonlyArray<string>> {
  return callDBus(bus, {
    busName: WATCHER_BUS_NAME,
    objectPath: WATCHER_PATH,
    interfaceName: PROPERTIES_INTERFACE,
    method: "Get",
    parameters: new GLib.Variant("(ss)", [WATCHER_BUS_NAME, "RegisteredStatusNotifierItems"]),
    replyType: "(v)",
  }).pipe(
    Effect.flatMap((reply) => decodeStrings(reply.getChildValue(0).recursiveUnpack())),
    Effect.catch((error) =>
      Effect.logDebug("The tray watcher is unavailable", Cause.fail(error)).pipe(Effect.as([])),
    ),
    // A GTKX binding that throws is a defect, which would otherwise end the stream.
    Effect.catchDefect((defect) =>
      Effect.logWarning("The tray watcher is unavailable", Cause.die(defect)).pipe(Effect.as([])),
    ),
  );
}

/** The item with `key`, or null when it's gone or its properties can't be read. */
function readItem(bus: Gio.DBusConnection, key: string): Effect.Effect<TrayItem | null> {
  const address = itemAddress(key);

  return callDBus(bus, {
    ...address,
    interfaceName: PROPERTIES_INTERFACE,
    method: "GetAll",
    parameters: new GLib.Variant("(s)", [ITEM_INTERFACE]),
    replyType: "(a{sv})",
  }).pipe(
    Effect.flatMap((reply) => decodeProperties(reply.getChildValue(0).recursiveUnpack())),
    Effect.map((properties) => trayItem(address, itemProperties(properties))),
    Effect.catch((error) =>
      Effect.logDebug("A tray item is unreadable", Cause.fail(error)).pipe(Effect.as(null)),
    ),
    // A GTKX binding that throws is a defect, which would otherwise end the stream.
    Effect.catchDefect((defect) =>
      Effect.logWarning("A tray item is unreadable", Cause.die(defect)).pipe(Effect.as(null)),
    ),
  );
}

/**
 * The bus name and object path in a watcher entry or item key, `:1.42/StatusNotifierItem`. Some
 * watchers list items by bus name alone, which means the default path.
 */
function itemAddress(entry: string): { readonly busName: string; readonly objectPath: string } {
  const slash = entry.indexOf("/");

  if (slash === -1) {
    return { busName: entry, objectPath: DEFAULT_ITEM_PATH };
  }

  return { busName: entry.slice(0, slash), objectPath: entry.slice(slash) };
}

/** The key for a watcher entry, which has the object path even when the entry doesn't. */
function itemKey(entry: string): string {
  const { busName, objectPath } = itemAddress(entry);
  return `${busName}${objectPath}`;
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

/** The tray item at `address` from its unpacked `org.kde.StatusNotifierItem` properties. */
function trayItem(
  address: { readonly busName: string; readonly objectPath: string },
  properties: ItemProperties,
): TrayItem {
  const status = itemStatus(properties.Status);
  const needsAttention = status === "needs-attention";
  const id = properties.Id ?? "";
  const attentionPixmaps = validPixmaps(properties.AttentionIconPixmap);
  const pixmaps =
    needsAttention && attentionPixmaps.length > 0
      ? attentionPixmaps
      : validPixmaps(properties.IconPixmap);
  const menuPath = nonEmpty(properties.Menu);

  return {
    key: `${address.busName}${address.objectPath}`,
    busName: address.busName,
    objectPath: address.objectPath,
    id,
    title: nonEmpty(properties.Title) ?? id,
    tooltipTitle: nonEmpty(properties.ToolTip?.[2]),
    tooltipDescription: nonEmpty(properties.ToolTip?.[3]),
    status,
    itemIsMenu: properties.ItemIsMenu ?? false,
    iconName:
      (needsAttention ? nonEmpty(properties.AttentionIconName) : null) ??
      nonEmpty(properties.IconName),
    iconThemePath: nonEmpty(properties.IconThemePath),
    iconPixmaps: pixmaps,
    menuPath: menuPath === "/" ? null : menuPath,
  };
}

/** The pixmaps whose pixels fill their size, leaving out empty or truncated ones. */
function validPixmaps(
  pixmaps: ReadonlyArray<readonly [number, number, Uint8Array]> | undefined,
): ReadonlyArray<TrayPixmap> {
  return (pixmaps ?? []).flatMap(([width, height, bytes]) =>
    width > 0 && height > 0 && bytes.length === width * height * 4
      ? [{ width, height, bytes }]
      : [],
  );
}

function itemStatus(status: string | undefined): TrayItemStatus {
  switch (status) {
    case "Passive":
      return "passive";
    case "NeedsAttention":
      return "needs-attention";
    default:
      return "active";
  }
}

/**
 * The visible entries of a `GetLayout` reply's nodes, at every level, without separators at the
 * start or end or next to each other, which hidden entries and apps' own menus can leave behind.
 */
function menuItems(nodes: ReadonlyArray<MenuNode>): ReadonlyArray<TrayMenuItem> {
  const items: Array<TrayMenuItem> = [];

  for (const [id, properties, children] of nodes) {
    if (properties.visible === false) {
      continue;
    }

    const kind = properties.type === "separator" ? "separator" : "standard";

    if (kind === "separator" && (items.length === 0 || items.at(-1)?.kind === "separator")) {
      continue;
    }

    const toggleType = toggleTypeOf(properties["toggle-type"]);
    const iconData = properties["icon-data"];
    const visibleChildren = menuItems(children);

    items.push({
      id,
      kind,
      label: unescapeMnemonics(properties.label ?? ""),
      enabled: properties.enabled ?? true,
      iconName: nonEmpty(properties["icon-name"]),
      iconData: iconData === undefined || iconData.length === 0 ? null : iconData,
      toggleType,
      toggleState: toggleType === null ? null : toggleStateOf(properties["toggle-state"]),
      hasSubmenu: properties["children-display"] === "submenu" || visibleChildren.length > 0,
      children: visibleChildren,
    });
  }

  if (items.at(-1)?.kind === "separator") {
    items.pop();
  }

  return items;
}

function toggleTypeOf(toggleType: string | undefined): TrayMenuItem["toggleType"] {
  if (toggleType === "checkmark" || toggleType === "radio") {
    return toggleType;
  }

  return null;
}

/** dbusmenu's `toggle-state`: 0 is off, 1 is on, and anything else, its default, indeterminate. */
function toggleStateOf(toggleState: number | undefined): TrayMenuItem["toggleState"] {
  switch (toggleState) {
    case 0:
      return "off";
    case 1:
      return "on";
    default:
      return "indeterminate";
  }
}

/** Removes GTK-style mnemonic underscores, `_Open` to `Open`, keeping an escaped `__` as `_`. */
function unescapeMnemonics(label: string): string {
  return label.replaceAll(/__?/g, (match) => (match === "__" ? "_" : ""));
}
