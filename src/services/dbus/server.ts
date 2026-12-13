import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import type { Scope } from "effect";
import { PROPERTIES_INTERFACE } from "./client.ts";

/** Common D-Bus type signatures accepted by our exported interfaces. */
export type DBusSignature =
  | "s"
  | "u"
  | "i"
  | "b"
  | "o"
  | "h"
  | "v"
  | "(so)"
  | "as"
  | "ao"
  | "a{ss}"
  | "a{sv}"
  | "aa{sv}"
  | "a(sa{sv})"
  | "a{oa{sa{sv}}}"
  | "a(iiay)"
  | "(sa(iiay)ss)"
  | "(ia{sv}av)"
  | "a(susussso)"
  | "(sa{sv})";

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
 * Answers `org.freedesktop.DBus.Properties` calls for the properties declared on `Spec`.
 * `exportDBusObject` validates the target interface, property name, write access, and variant
 * type before calling `get` or `set`.
 */
export type DBusPropertyHandlers<Spec extends DBusInterfaceSpec> = {
  readonly get: (name: DBusPropertyName<Spec>) => GLib.Variant;
  readonly set: (name: DBusPropertyName<Spec>, value: GLib.Variant) => void;
};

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
      const runSync = Effect.runSyncWith(yield* Effect.context<never>());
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

          try {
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
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            runSync(
              Effect.logWarning("D-Bus handler failed unexpectedly", {
                objectPath,
                interfaceName,
                methodName,
                error: message,
              }),
            );
            invocation.returnDbusError("org.freedesktop.DBus.Error.Failed", message);
          }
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

  if (methodName !== "Get" && methodName !== "GetAll" && methodName !== "Set") {
    invocation.returnDbusError(
      "org.freedesktop.DBus.Error.UnknownMethod",
      `Unknown method ${methodName}`,
    );
    return;
  }

  const [targetInterface] = parameters.getChildValue(0).getString();

  if (targetInterface !== spec.name && !(methodName === "GetAll" && targetInterface === "")) {
    invocation.returnDbusError(
      "org.freedesktop.DBus.Error.UnknownInterface",
      `Unknown interface ${targetInterface}`,
    );
    return;
  }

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

  if (property.access !== "readwrite") {
    invocation.returnDbusError(
      "org.freedesktop.DBus.Error.PropertyReadOnly",
      `Property ${spec.name}.${name} is not writable`,
    );
    return;
  }

  const value = parameters.getChildValue(2).getVariant();

  if (value.getTypeString() !== property.type) {
    invocation.returnDbusError(
      "org.freedesktop.DBus.Error.InvalidArgs",
      `Property ${spec.name}.${name} expects type ${property.type}, got ${value.getTypeString()}`,
    );
    return;
  }

  properties.set(property.name, value);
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
