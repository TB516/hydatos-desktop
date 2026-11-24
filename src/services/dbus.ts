import * as Gio from "@gtkx/gi/gio";
import type * as GLib from "@gtkx/gi/glib";
import { Effect, type Scope } from "effect";

/** Common D-Bus argument type signatures accepted by our exported interfaces. */
export type DBusSignature = "s" | "u" | "i" | "b" | "o" | "as" | "a{ss}" | "a{sv}" | "a(sa{sv})";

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

/** Typed definition of a D-Bus interface exported by the shell. */
export type DBusInterfaceSpec = {
  readonly name: string;
  readonly methods: ReadonlyArray<DBusMethodSpec>;
};

/** Union of method names declared on `Spec`. */
export type DBusMethodName<Spec extends DBusInterfaceSpec> = Spec["methods"][number]["name"];

/** Exhaustive handler map for every method declared on `Spec`. */
export type DBusMethodHandlers<Spec extends DBusInterfaceSpec> = {
  readonly [Name in DBusMethodName<Spec>]: (
    parameters: GLib.Variant,
    invocation: Gio.DBusMethodInvocation,
  ) => void;
};

/** Subscription filter for `Gio.DBusConnection.signalSubscribe`. */
export type DBusSignalFilter = {
  readonly sender: string | null;
  readonly interfaceName: string | null;
  readonly member: string | null;
  readonly objectPath: string | null;
  readonly arg0?: string | null | undefined;
};

/** Connects to the system D-Bus, returning null when the system bus is unavailable. */
export const getSystemBus: Effect.Effect<Gio.DBusConnection | null> = Effect.try(() =>
  Gio.busGetSync(Gio.BusType.SYSTEM, null),
).pipe(Effect.orElseSucceed(() => null));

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

/** Converts a typed `DBusInterfaceSpec` into GIO's `DBusInterfaceInfo` via `DBusNodeInfo.newForXml`. */
export function buildDBusInterfaceInfo(spec: DBusInterfaceSpec): Gio.DBusInterfaceInfo {
  const xml = renderIntrospectionXml(spec);
  const nodeInfo = Gio.DBusNodeInfo.newForXml(xml);
  const interfaceInfo = nodeInfo.lookupInterface(spec.name);

  if (interfaceInfo === null) {
    throw new Error(`D-Bus interface "${spec.name}" missing after parsing introspection XML`);
  }

  return interfaceInfo;
}

/**
 * Exports a D-Bus object at `objectPath` for the lifetime of the current `Scope`, dispatching
 * incoming calls to an exhaustive, type-checked handler map and replying with `UnknownMethod`
 * for anything else.
 */
export function exportDBusObject<const Spec extends DBusInterfaceSpec>(
  bus: Gio.DBusConnection,
  objectPath: string,
  spec: Spec,
  handlers: DBusMethodHandlers<Spec>,
): Effect.Effect<number, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const interfaceInfo = buildDBusInterfaceInfo(spec);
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
          _iface: string,
          methodName: string,
          parameters: GLib.Variant,
          invocation: Gio.DBusMethodInvocation,
        ) => {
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

  return `<node>\n  <interface name="${escapeXml(spec.name)}">\n${methods}\n  </interface>\n</node>`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
