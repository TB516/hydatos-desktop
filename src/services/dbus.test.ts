import { expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { buildDBusInterfaceInfo, callDBus, DBusCallFailed } from "./dbus.ts";
import { polkitAgentInterface } from "./polkit.ts";

it.effect("builds valid GIO introspection metadata for the Polkit agent interface", () =>
  Effect.gen(function* () {
    const info = yield* buildDBusInterfaceInfo(polkitAgentInterface);

    expect(info.name).toBe("org.freedesktop.PolicyKit1.AuthenticationAgent");

    const begin = info.lookupMethod("BeginAuthentication");
    expect(begin).not.toBeNull();
    expect(begin?.inArgs.map((arg) => [arg.name, arg.signature])).toEqual([
      ["action_id", "s"],
      ["message", "s"],
      ["icon_name", "s"],
      ["details", "a{ss}"],
      ["cookie", "s"],
      ["identities", "a(sa{sv})"],
    ]);

    const cancel = info.lookupMethod("CancelAuthentication");
    expect(cancel).not.toBeNull();
    expect(cancel?.inArgs.map((arg) => [arg.name, arg.signature])).toEqual([["cookie", "s"]]);
  }),
);

it.effect("fails the call like any other when its reply can't be read", () =>
  Effect.gen(function* () {
    const bus = yield* privateBus;
    const getId = {
      busName: "org.freedesktop.DBus",
      objectPath: "/org/freedesktop/DBus",
      interfaceName: "org.freedesktop.DBus",
      method: "GetId",
      replyType: "(s)",
    };

    const id = yield* callDBus(bus, getId, (reply) => reply.getChildValue(0).getString()[0]);
    expect(id).toMatch(/^[0-9a-f]{32}$/);

    // A reply missing what the reader expects throws while it's read.
    const unreadable = yield* Effect.exit(
      callDBus(bus, getId, (reply) => reply.getChildValue(3).getString()),
    );
    expect(unreadable).toStrictEqual(Exit.fail(expect.any(DBusCallFailed)));
  }).pipe(Effect.scoped),
);
