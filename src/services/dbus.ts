import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Option, Schema, type Scope } from "effect";

const DBUS_BUS_NAME = "org.freedesktop.DBus";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";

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

/** Common D-Bus type signatures accepted by our exported interfaces. */
export type DBusSignature =
  | "s"
  | "u"
  | "i"
  | "b"
  | "o"
  | "v"
  | "as"
  | "a{ss}"
  | "a{sv}"
  | "aa{sv}"
  | "a(sa{sv})"
  | "a{oa{sa{sv}}}"
  | "a(iiay)"
  | "(sa(iiay)ss)"
  | "(ia{sv}av)";

/** One argument of an exported D-Bus method. */
export type DBusArgSpec = {
  readonly name: string;
  readonly type: DBusSignature;
  readonly direction: "in" | "out";
};

/** One method on an exported D-Bus interface. */
export type DBusMethodSpec = {
  readonly name: string;
  readonly args: ReadonlyArray<DBusArgSpec>;
};

/** One property on an exported D-Bus interface. */
export type DBusPropertySpec = {
  readonly name: string;
  readonly type: DBusSignature;
  readonly access: "read" | "readwrite";
};

/** One signal on an exported D-Bus interface, emitted with `Gio.DBusConnection.emitSignal`. */
export type DBusSignalSpec = {
  readonly name: string;
  readonly args: ReadonlyArray<{ readonly name: string; readonly type: DBusSignature }>;
};

/** Typed definition of a D-Bus interface exported by the shell. */
export type DBusInterfaceSpec = {
  readonly name: string;
  readonly methods: ReadonlyArray<DBusMethodSpec>;
  readonly properties?: ReadonlyArray<DBusPropertySpec>;
  /** Signals the interface emits, so introspection lists them. */
  readonly signals?: ReadonlyArray<DBusSignalSpec>;
};

/** Union of method names declared on `Spec`. */
export type DBusMethodName<Spec extends DBusInterfaceSpec> = Spec["methods"][number]["name"];

/** Union of property names declared on `Spec`. */
export type DBusPropertyName<Spec extends DBusInterfaceSpec> = NonNullable<
  Spec["properties"]
>[number]["name"];

/** Exhaustive handler map for every method declared on `Spec`. */
export type DBusMethodHandlers<Spec extends DBusInterfaceSpec> = {
  readonly [Name in DBusMethodName<Spec>]: (
    parameters: GLib.Variant,
    invocation: Gio.DBusMethodInvocation,
  ) => void;
};

/**
 * Answers `org.freedesktop.DBus.Properties` calls for the properties declared on `Spec`. GDBus
 * has already checked that a property exists, that it's writable, and the type of a new value.
 */
export type DBusPropertyHandlers<Spec extends DBusInterfaceSpec> = {
  readonly get: (name: DBusPropertyName<Spec>) => GLib.Variant;
  readonly set: (name: DBusPropertyName<Spec>, value: GLib.Variant) => void;
};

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

/** Connects to the system D-Bus, returning null when the system bus is unavailable. */
export const getSystemBus: Effect.Effect<Gio.DBusConnection | null> = Effect.try(() =>
  Gio.busGetSync(Gio.BusType.SYSTEM, null),
).pipe(Effect.orElseSucceed(() => null));

/** Connects to the session D-Bus, returning null when the session bus is unavailable. */
export const getSessionBus: Effect.Effect<Gio.DBusConnection | null> = Effect.try(() =>
  Gio.busGetSync(Gio.BusType.SESSION, null),
).pipe(Effect.orElseSucceed(() => null));

/**
 * Calls a D-Bus method and returns its reply, or what `read` takes from it. It never starts a
 * service that isn't running: optional services report themselves unavailable instead of the shell
 * activating them. Reading a reply can throw, from a GTKX binding or a value that isn't there, so
 * `read` runs as part of the call, and a reply it can't read fails the call like any other.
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
  read: (reply: GLib.Variant) => unknown = (reply) => reply,
): Effect.Effect<unknown, DBusCallFailed> {
  return Effect.tryPromise({
    try: async () =>
      read(
        await bus.call(
          call.busName,
          call.objectPath,
          call.interfaceName,
          call.method,
          call.parameters ?? null,
          call.replyType === undefined ? null : new GLib.VariantType(call.replyType),
          Gio.DBusCallFlags.NO_AUTO_START,
          call.timeoutMs ?? -1,
        ),
      ),
    catch: (error) =>
      new DBusCallFailed({ message: error instanceof Error ? error.message : String(error) }),
  });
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

/**
 * Converts a typed `DBusInterfaceSpec` into GIO's `DBusInterfaceInfo` via `DBusNodeInfo.newForXml`.
 * The XML comes from the spec, so GIO rejecting it is a defect.
 */
export function buildDBusInterfaceInfo(
  spec: DBusInterfaceSpec,
): Effect.Effect<Gio.DBusInterfaceInfo> {
  return Effect.gen(function* () {
    const interfaceInfo = yield* Effect.sync(() =>
      Gio.DBusNodeInfo.newForXml(renderIntrospectionXml(spec)).lookupInterface(spec.name),
    );

    if (interfaceInfo === null) {
      return yield* Effect.die(
        new Error(`D-Bus interface "${spec.name}" missing after parsing introspection XML`),
      );
    }

    return interfaceInfo;
  });
}

/**
 * Exports a D-Bus object at `objectPath` for the lifetime of the current `Scope`, dispatching
 * incoming calls to an exhaustive, type-checked handler map and replying with `UnknownMethod`
 * for anything else. The properties `Spec` declares are read and set through `properties`.
 */
export function exportDBusObject<const Spec extends DBusInterfaceSpec>(
  bus: Gio.DBusConnection,
  objectPath: string,
  spec: Spec,
  handlers: DBusMethodHandlers<Spec>,
  properties?: DBusPropertyHandlers<Spec>,
): Effect.Effect<number, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.gen(function* () {
      const interfaceInfo = yield* buildDBusInterfaceInfo(spec);
      const dispatch = new Map<
        string,
        (parameters: GLib.Variant, invocation: Gio.DBusMethodInvocation) => void
      >(Object.entries(handlers));

      return bus.registerObjectWithClosures2(
        objectPath,
        interfaceInfo,
        (
          _connection: Gio.DBusConnection,
          _sender: string,
          _path: string,
          interfaceName: string,
          methodName: string,
          parameters: GLib.Variant,
          invocation: Gio.DBusMethodInvocation,
        ) => {
          // Production builds drop GIO classes no code uses as a value, and an invocation would
          // then arrive without its methods. This check is what keeps the class in the build, so
          // it always passes: GDBus only ever calls this with an invocation, which can't be
          // answered without its methods anyway.
          if (!(invocation instanceof Gio.DBusMethodInvocation)) {
            return;
          }

          // Without property closures, GDBus passes Properties calls to the method handler.
          if (interfaceName === PROPERTIES_INTERFACE) {
            answerPropertyCall(spec, properties, methodName, parameters, invocation);
            return;
          }

          const handler = dispatch.get(methodName);

          if (handler === undefined) {
            invocation.returnDbusError(
              "org.freedesktop.DBus.Error.UnknownMethod",
              `Unknown method ${methodName}`,
            );
            return;
          }

          handler(parameters, invocation);
        },
        null,
        null,
      );
    }),
    (registrationId) => Effect.sync(() => bus.unregisterObject(registrationId)),
  );
}

function answerPropertyCall<Spec extends DBusInterfaceSpec>(
  spec: Spec,
  properties: DBusPropertyHandlers<Spec> | undefined,
  methodName: string,
  parameters: GLib.Variant,
  invocation: Gio.DBusMethodInvocation,
) {
  const declared = spec.properties ?? [];

  if (properties === undefined) {
    invocation.returnDbusError(
      "org.freedesktop.DBus.Error.UnknownProperty",
      `${spec.name} has no properties`,
    );
    return;
  }

  if (methodName === "GetAll") {
    const values: Record<string, GLib.Variant> = {};

    for (const property of declared) {
      values[property.name] = properties.get(property.name);
    }

    invocation.returnValue(new GLib.Variant("(a{sv})", [values]));
    return;
  }

  const [name] = parameters.getChildValue(1).getString();
  const property = declared.find((candidate) => candidate.name === name);

  if (property === undefined) {
    invocation.returnDbusError(
      "org.freedesktop.DBus.Error.UnknownProperty",
      `${spec.name} has no property ${name}`,
    );
    return;
  }

  if (methodName === "Get") {
    invocation.returnValue(new GLib.Variant("(v)", [properties.get(property.name)]));
    return;
  }

  properties.set(property.name, parameters.getChildValue(2).getVariant());
  invocation.returnValue(null);
}

function renderIntrospectionXml(spec: DBusInterfaceSpec): string {
  const methods = spec.methods
    .map((method) => {
      const args = method.args
        .map(
          (arg) =>
            `      <arg name="${escapeXml(arg.name)}" type="${escapeXml(arg.type)}" direction="${arg.direction}"/>`,
        )
        .join("\n");

      return `    <method name="${escapeXml(method.name)}">\n${args}\n    </method>`;
    })
    .join("\n");

  const properties = (spec.properties ?? [])
    .map(
      (property) =>
        `    <property name="${escapeXml(property.name)}" type="${escapeXml(property.type)}" access="${property.access}"/>`,
    )
    .join("\n");

  const signals = (spec.signals ?? [])
    .map((signal) => {
      const args = signal.args
        .map((arg) => `      <arg name="${escapeXml(arg.name)}" type="${escapeXml(arg.type)}"/>`)
        .join("\n");

      return `    <signal name="${escapeXml(signal.name)}">\n${args}\n    </signal>`;
    })
    .join("\n");

  return `<node>\n  <interface name="${escapeXml(spec.name)}">\n${methods}\n${properties}\n${signals}\n  </interface>\n</node>`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
