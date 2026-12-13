import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Option, Schema } from "effect";
import type { Scope } from "effect";

const DBUS_BUS_NAME = "org.freedesktop.DBus";

/** The standard interface for reading and setting another object's properties. */
export const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";

/**
 * Makes a reader for one property in a D-Bus property map, which gives undefined when the property
 * is missing or isn't the shape the spec gives it, since apps often leave some out or get them wrong.
 */
export function propertyOf<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  const decode = Schema.decodeUnknownOption(schema);
  return (value: unknown): S["Type"] | undefined => Option.getOrUndefined(decode(value));
}

/** Reads a string property. */
export const stringProperty = propertyOf(Schema.String);

/** Reads a boolean property. */
export const booleanProperty = propertyOf(Schema.Boolean);

/** Subscription filter for `Gio.DBusConnection.signalSubscribe`. */
export type DBusSignalFilter = {
  readonly sender: string | null;
  readonly interfaceName: string | null;
  readonly member: string | null;
  readonly objectPath: string | null;
  readonly arg0?: string | null | undefined;
};

/** A D-Bus method call failed, its service isn't running, or its reply had the wrong type. */
export class DBusCallFailed extends Schema.TaggedError<
  DBusCallFailed,
  { readonly brand: unique symbol }
>()("DBusCallFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** One D-Bus method call. */
export type DBusCall = {
  readonly busName: string;
  readonly objectPath: string;
  readonly interfaceName: string;
  readonly method: string;
  readonly parameters?: GLib.Variant;
  /** The reply's type, such as `(a{sv})`, which GIO checks before the reply is returned. */
  readonly replyType?: string;
  /** How long to wait for the reply, in milliseconds. Defaults to GIO's own timeout. */
  readonly timeoutMs?: number;
};

/** GIO couldn't connect to a bus. */
class BusUnavailable extends Schema.TaggedError<
  BusUnavailable,
  { readonly brand: unique symbol }
>()("BusUnavailable", {
  cause: Schema.Defect(),
}) {}

function connectBus(type: Gio.BusType): Effect.Effect<Gio.DBusConnection | null> {
  return Effect.try({
    // oxlint-disable-next-line no-restricted-properties -- the one place the shell connects to a bus
    try: () => Gio.busGetSync(type, null),
    catch: (cause) => new BusUnavailable({ cause }),
  }).pipe(Effect.orElseSucceed(() => null));
}

/** Connects to the system D-Bus, returning null when the system bus is unavailable. */
export const getSystemBus = connectBus(Gio.BusType.SYSTEM);

/** Connects to the session D-Bus, returning null when the session bus is unavailable. */
export const getSessionBus = connectBus(Gio.BusType.SESSION);

/**
 * Calls a D-Bus method and returns its reply, or what `read` takes from it. It never starts a
 * service that isn't running: optional services report themselves unavailable instead of the shell
 * activating them, and a service the shell needs is started with `startDBusService`. Reading a reply can throw, from a
 * GTKX binding or a value that isn't there, so `read` runs as part of the call, and a reply it
 * can't read fails the call like any other.
 */
export function callDBus(
  bus: Gio.DBusConnection,
  call: DBusCall,
): Effect.Effect<GLib.Variant, DBusCallFailed>;
export function callDBus<A>(
  bus: Gio.DBusConnection,
  call: DBusCall,
  read: (reply: GLib.Variant) => A,
): Effect.Effect<A, DBusCallFailed>;
export function callDBus(
  bus: Gio.DBusConnection,
  call: DBusCall,
  // oxlint-disable-next-line quality/no-unknown-returns -- the overloads above give callers the reply's real type
  read: (reply: GLib.Variant) => unknown = (reply) => reply,
): Effect.Effect<unknown, DBusCallFailed> {
  return Effect.tryPromise({
    try: async (signal) => {
      // Interrupting the call (or timing it out) cancels it in GIO too.
      const cancellable = new Gio.Cancellable();
      const cancel = () => cancellable.cancel();
      signal.addEventListener("abort", cancel, { once: true });

      try {
        return read(
          await bus.call(
            call.busName,
            call.objectPath,
            call.interfaceName,
            call.method,
            call.parameters ?? null,
            call.replyType === undefined ? null : new GLib.VariantType(call.replyType),
            Gio.DBusCallFlags.NO_AUTO_START,
            call.timeoutMs ?? -1,
            cancellable,
          ),
        );
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    catch: (cause) =>
      new DBusCallFailed({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });
}

/**
 * Calls a D-Bus method whose reply carries Unix file descriptors, such as logind's `Inhibit`.
 * Like `callDBus`, it never auto-starts services and cancels in GIO when interrupted.
 */
export function callDBusWithUnixFdList<A>(
  bus: Gio.DBusConnection,
  call: DBusCall,
  read: (reply: GLib.Variant, fdList: Gio.UnixFDList | null) => A,
): Effect.Effect<A, DBusCallFailed> {
  return Effect.tryPromise({
    try: async (signal) => {
      const cancellable = new Gio.Cancellable();
      const cancel = () => cancellable.cancel();
      signal.addEventListener("abort", cancel, { once: true });

      try {
        const [reply, fdList] = await bus.callWithUnixFdList(
          call.busName,
          call.objectPath,
          call.interfaceName,
          call.method,
          call.parameters ?? null,
          call.replyType === undefined ? null : new GLib.VariantType(call.replyType),
          Gio.DBusCallFlags.NO_AUTO_START,
          call.timeoutMs ?? -1,
          null,
          cancellable,
        );
        return read(reply, fdList);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    catch: (cause) =>
      new DBusCallFailed({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });
}

/**
 * Asks the bus to start `name` if it isn't running, and waits until it is. Only for a service the
 * shell needs that the bus starts on demand, like polkitd.
 */
export function startDBusService(
  bus: Gio.DBusConnection,
  name: string,
): Effect.Effect<void, DBusCallFailed> {
  return callDBus(bus, {
    busName: DBUS_BUS_NAME,
    objectPath: "/org/freedesktop/DBus",
    interfaceName: DBUS_BUS_NAME,
    method: "StartServiceByName",
    parameters: GLib.Variant.newTuple([GLib.Variant.newString(name), GLib.Variant.newUint32(0)]),
    replyType: "(u)",
  }).pipe(Effect.asVoid);
}

/** Sets one property through `org.freedesktop.DBus.Properties.Set`. */
export function setDBusProperty(
  bus: Gio.DBusConnection,
  target: { readonly busName: string; readonly objectPath: string; readonly interfaceName: string },
  name: string,
  value: GLib.Variant,
): Effect.Effect<void, DBusCallFailed> {
  return callDBus(bus, {
    busName: target.busName,
    objectPath: target.objectPath,
    interfaceName: PROPERTIES_INTERFACE,
    method: "Set",
    parameters: new GLib.Variant("(ssv)", [target.interfaceName, name, value]),
  }).pipe(Effect.asVoid);
}

/**
 * Filter for the bus's `NameOwnerChanged` signal about `name`, for a service starting or stopping,
 * or about every name when null.
 */
export function nameOwnerChanged(name: string | null): DBusSignalFilter {
  return {
    sender: DBUS_BUS_NAME,
    interfaceName: DBUS_BUS_NAME,
    member: "NameOwnerChanged",
    objectPath: "/org/freedesktop/DBus",
    arg0: name,
  };
}

/**
 * Filter for `PropertiesChanged` from `sender`, on `objectPath` or on every path when null, and
 * only for the properties of `changedInterface` when given.
 */
export function propertiesChanged(
  sender: string,
  objectPath: string | null,
  changedInterface?: string,
): DBusSignalFilter {
  return {
    sender,
    interfaceName: PROPERTIES_INTERFACE,
    member: "PropertiesChanged",
    objectPath,
    arg0: changedInterface,
  };
}

/**
 * Subscribes to a D-Bus signal within the current `Scope` and unsubscribes automatically when
 * the scope closes.
 */
export function subscribeDBusSignal(
  bus: Gio.DBusConnection,
  filter: DBusSignalFilter,
  handler: (parameters: GLib.Variant) => void,
): Effect.Effect<number, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() =>
      bus.signalSubscribe(
        filter.sender,
        filter.interfaceName,
        filter.member,
        filter.objectPath,
        filter.arg0 ?? null,
        Gio.DBusSignalFlags.NONE,
        (_connection, _sender, _path, _iface, _signal, parameters) => {
          handler(parameters);
        },
      ),
    ),
    (subscriptionId) => Effect.sync(() => bus.signalUnsubscribe(subscriptionId)),
  );
}
