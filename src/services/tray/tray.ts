import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Queue,
  RcRef,
  Schema,
  Scope,
  Stream,
} from "effect";
import {
  callDBus,
  getSessionBus,
  nameOwnerChanged,
  propertiesChanged,
  subscribeDBusSignal,
} from "../dbus.ts";
import {
  decodeMenuLayout,
  decodeProperties,
  itemAddress,
  itemKey,
  itemProperties,
  menuItems,
  type TrayItem,
  type TrayItemStatus,
  type TrayMenuItem,
  type TrayPixmap,
  trayItem,
} from "./parse.ts";
import { serveWatcher, WATCHER_BUS_NAME, WATCHER_PATH } from "./watcher.ts";

export type { TrayItem, TrayItemStatus, TrayMenuItem, TrayPixmap };

const ITEM_INTERFACE = "org.kde.StatusNotifierItem";
const MENU_INTERFACE = "com.canonical.dbusmenu";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";
/** How long a menu gets to prepare itself before it's read anyway. */
const MENU_PREPARE_TIMEOUT_MS = 1_000;

/** A tray app refused a click or a menu request, or isn't on the bus anymore. */
export class TrayCallFailed extends Schema.TaggedError<
  TrayCallFailed,
  { readonly brand: unique symbol }
>()("TrayCallFailed", {
  message: Schema.String,
}) {}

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
