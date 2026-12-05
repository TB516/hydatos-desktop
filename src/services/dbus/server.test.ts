import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { polkitAgentInterface } from "../polkit/polkit.ts";
import { buildDBusInterfaceInfo } from "./server.ts";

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
