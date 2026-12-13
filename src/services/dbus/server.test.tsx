import * as GLib from "@gtkx/gi/glib";
import { expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { privateBus } from "../../../tests/fixtures/dbus.ts";
import { callDBus, DBusCallFailed, PROPERTIES_INTERFACE } from "./client.ts";
import { exportDBusObject } from "./server.ts";
import type { DBusInterfaceSpec } from "./server.ts";

const testInterface = {
  name: "org.hydatos.TestServer",
  methods: [{ name: "Boom", args: [] }],
  properties: [
    { name: "ReadOnly", type: "s", access: "read" },
    { name: "Writable", type: "u", access: "readwrite" },
  ],
} as const satisfies DBusInterfaceSpec;

it.live("validates property writes and turns unexpected handler throws into D-Bus errors", () =>
  Effect.gen(function* () {
    const bus = yield* privateBus;
    const busName = bus.getUniqueName() ?? "";
    const objectPath = "/org/hydatos/TestServer";
    let writable = 1;
    const sets: Array<string> = [];

    yield* exportDBusObject(
      bus,
      objectPath,
      testInterface,
      {
        Boom: () => {
          throw new Error("handler exploded");
        },
      },
      {
        get: (name) =>
          name === "ReadOnly" ? GLib.Variant.newString("fixed") : GLib.Variant.newUint32(writable),
        set: (name, value) => {
          sets.push(name);
          if (name === "Writable") {
            writable = value.getUint32();
          }
        },
      },
    );

    const setProperty = (name: string, value: GLib.Variant) =>
      callDBus(bus, {
        busName,
        objectPath,
        interfaceName: PROPERTIES_INTERFACE,
        method: "Set",
        parameters: GLib.Variant.newTuple([
          GLib.Variant.newString(testInterface.name),
          GLib.Variant.newString(name),
          GLib.Variant.newVariant(value),
        ]),
      });

    // Read-only properties reject writes without invoking `set`.
    const readOnlyWrite = yield* Effect.exit(
      setProperty("ReadOnly", GLib.Variant.newString("nope")),
    );
    expect(readOnlyWrite).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));
    expect(sets).toEqual([]);

    // Type mismatches reject writes without invoking `set`.
    const wrongTypeWrite = yield* Effect.exit(
      setProperty("Writable", GLib.Variant.newString("not-a-uint32")),
    );
    expect(wrongTypeWrite).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));
    expect(sets).toEqual([]);

    // Valid writes succeed and update the value.
    yield* setProperty("Writable", GLib.Variant.newUint32(42));
    expect(sets).toEqual(["Writable"]);
    expect(writable).toBe(42);

    // Unexpected handler exceptions return a D-Bus error instead of crashing the shell.
    const boom = yield* Effect.exit(
      callDBus(bus, {
        busName,
        objectPath,
        interfaceName: testInterface.name,
        method: "Boom",
      }),
    );
    expect(boom).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));
  }).pipe(Effect.scoped),
);
