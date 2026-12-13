import * as GLib from "@gtkx/gi/glib";
import { expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { privateBus } from "../../../tests/fixtures/dbus.ts";
import { callDBus, DBusCallFailed, PROPERTIES_INTERFACE } from "./client.ts";
import { exportDBusObject } from "./server.ts";
import type { DBusInterfaceSpec } from "./server.ts";

const testInterface = {
  name: "org.hydatos.TestServer",
  methods: [
    { name: "Boom", args: [] },
    { name: "Ping", args: [{ name: "reply", type: "s", direction: "out" }] },
  ],
  properties: [{ name: "Broken", type: "s", access: "readwrite" }],
} as const satisfies DBusInterfaceSpec;

it.live(
  "turns unexpected throws in method and property handlers into D-Bus errors and keeps serving",
  () =>
    Effect.gen(function* () {
      const bus = yield* privateBus;
      const busName = bus.getUniqueName() ?? "";
      const objectPath = "/org/hydatos/TestServer";

      yield* exportDBusObject(
        bus,
        objectPath,
        testInterface,
        {
          Boom: () => {
            throw new Error("handler exploded");
          },
          Ping: (_parameters, invocation) => {
            invocation.returnValue(new GLib.Variant("(s)", ["pong"]));
          },
        },
        {
          get: () => {
            throw new Error("getter exploded");
          },
          set: () => {
            throw new Error("setter exploded");
          },
        },
      );

      const boom = yield* Effect.exit(
        callDBus(bus, {
          busName,
          objectPath,
          interfaceName: testInterface.name,
          method: "Boom",
        }),
      );
      expect(boom).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));

      const brokenGet = yield* Effect.exit(
        callDBus(bus, {
          busName,
          objectPath,
          interfaceName: PROPERTIES_INTERFACE,
          method: "Get",
          parameters: GLib.Variant.newTuple([
            GLib.Variant.newString(testInterface.name),
            GLib.Variant.newString("Broken"),
          ]),
        }),
      );
      expect(brokenGet).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));

      const brokenSet = yield* Effect.exit(
        callDBus(bus, {
          busName,
          objectPath,
          interfaceName: PROPERTIES_INTERFACE,
          method: "Set",
          parameters: GLib.Variant.newTuple([
            GLib.Variant.newString(testInterface.name),
            GLib.Variant.newString("Broken"),
            GLib.Variant.newVariant(GLib.Variant.newString("value")),
          ]),
        }),
      );
      expect(brokenSet).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));

      // Subsequent calls still succeed cleanly after a handler threw.
      const pong = yield* callDBus(
        bus,
        {
          busName,
          objectPath,
          interfaceName: testInterface.name,
          method: "Ping",
          replyType: "(s)",
        },
        (reply) => reply.getChildValue(0).getString()[0],
      );
      expect(pong).toBe("pong");
    }).pipe(Effect.scoped),
);
