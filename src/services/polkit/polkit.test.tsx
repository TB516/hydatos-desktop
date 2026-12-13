import * as GLib from "@gtkx/gi/glib";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Exit, Fiber, Layer, Queue, Result, Scope, Stream } from "effect";
import { ownBusName, privateBus } from "../../../tests/fixtures/dbus.ts";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import { callDBus } from "../dbus/client.ts";
import { exportDBusObject } from "../dbus/server.ts";
import type { DBusInterfaceSpec } from "../dbus/server.ts";
import { Logind } from "../logind.ts";
import { Polkit } from "./polkit.ts";

const AUTHORITY_BUS_NAME = "org.freedesktop.PolicyKit1";
const AUTHORITY_PATH = "/org/freedesktop/PolicyKit1/Authority";
const AUTHORITY_INTERFACE = "org.freedesktop.PolicyKit1.Authority";

const authoritySpec = {
  name: AUTHORITY_INTERFACE,
  methods: [
    {
      name: "RegisterAuthenticationAgent",
      args: [
        { name: "subject", type: "(sa{sv})", direction: "in" },
        { name: "locale", type: "s", direction: "in" },
        { name: "object_path", type: "s", direction: "in" },
      ],
    },
    {
      name: "UnregisterAuthenticationAgent",
      args: [
        { name: "subject", type: "(sa{sv})", direction: "in" },
        { name: "object_path", type: "s", direction: "in" },
      ],
    },
  ],
} as const satisfies DBusInterfaceSpec;

/** Stand-in polkitd authority recording agent registrations and unregistrations. */
const fakeAuthority = Effect.fn("fakeAuthority")(function* () {
  const bus = yield* privateBus;
  const events = yield* Queue.unbounded<string>();

  yield* exportDBusObject(bus, AUTHORITY_PATH, authoritySpec, {
    RegisterAuthenticationAgent: (parameters, invocation) => {
      const [objectPath] = parameters.getChildValue(2).getString();
      Queue.offerUnsafe(events, `register:${objectPath}`);
      invocation.returnValue(null);
    },
    UnregisterAuthenticationAgent: (parameters, invocation) => {
      const [objectPath] = parameters.getChildValue(1).getString();
      Queue.offerUnsafe(events, `unregister:${objectPath}`);
      invocation.returnValue(null);
    },
  });

  yield* ownBusName(bus, AUTHORITY_BUS_NAME);

  return {
    nextEvent: Queue.take(events).pipe(Effect.timeout("5 seconds")),
    bus,
  };
});

const standInLogind = Layer.succeed(
  Logind,
  Logind.of({
    session: Effect.succeed({ sessionId: "1", objectPath: "/org/freedesktop/login1/session/_31" }),
    lockEvents: Stream.empty,
    lockedHint: Effect.succeed(false),
    setLockedHint: () => Effect.void,
    sleepInhibited: Stream.make(false),
    setBrightness: () => Effect.void,
    suspend: Effect.void,
    reboot: Effect.void,
    powerOff: Effect.void,
    logout: Effect.void,
  }),
);

it.live("registers with polkitd, re-registers when polkitd restarts, and unregisters on stop", () =>
  Effect.gen(function* () {
    const firstAuthorityScope = yield* Scope.fork(yield* Scope.Scope);
    const firstAuthority = yield* fakeAuthority().pipe(Scope.provide(firstAuthorityScope));

    const agentBus = yield* privateBus;
    const polkit = Context.get(
      yield* Layer.build(Polkit.layerOn(agentBus).pipe(Layer.provide(standInLogind))),
      Polkit,
    );

    const agentScope = yield* Scope.fork(yield* Scope.Scope);
    yield* polkit.runAgent.pipe(Effect.forkIn(agentScope));

    expect(yield* firstAuthority.nextEvent).toBe("register:/org/hydatos/PolkitAgent");

    // Simulate polkitd restarting: the first daemon leaves and a new one claims the name.
    yield* Scope.close(firstAuthorityScope, Exit.void);
    const secondAuthority = yield* fakeAuthority();
    expect(yield* secondAuthority.nextEvent).toBe("register:/org/hydatos/PolkitAgent");

    // Stopping the agent unregisters cleanly.
    yield* Scope.close(agentScope, Exit.void);
    expect(yield* secondAuthority.nextEvent).toBe("unregister:/org/hydatos/PolkitAgent");
  }),
);

it.live("enqueues and cancels prompts over D-Bus", () =>
  Effect.gen(function* () {
    const authority = yield* fakeAuthority();
    const agentBus = yield* privateBus;
    const polkit = Context.get(
      yield* Layer.build(Polkit.layerOn(agentBus).pipe(Layer.provide(standInLogind))),
      Polkit,
    );
    const nextPrompt = yield* watchStates(polkit.prompt);
    expect(yield* nextPrompt((prompt) => prompt === null)).toBeNull();

    const agentScope = yield* Scope.fork(yield* Scope.Scope);
    yield* polkit.runAgent.pipe(Effect.forkIn(agentScope));
    const registration = yield* authority.nextEvent;
    expect(registration).toBe("register:/org/hydatos/PolkitAgent");

    // Send BeginAuthentication from the authority to the agent on the private bus.
    const uid = process.getuid?.() ?? 1000;
    const identities = GLib.Variant.newArray(new GLib.VariantType("(sa{sv})"), [
      GLib.Variant.newTuple([
        GLib.Variant.newString("unix-user"),
        GLib.Variant.newArray(new GLib.VariantType("{sv}"), [
          GLib.Variant.newDictEntry(
            GLib.Variant.newString("uid"),
            GLib.Variant.newVariant(GLib.Variant.newUint32(uid)),
          ),
        ]),
      ]),
    ]);
    const authCall = callDBus(authority.bus, {
      busName: agentBus.getUniqueName() ?? "",
      objectPath: "/org/hydatos/PolkitAgent",
      interfaceName: "org.freedesktop.PolicyKit1.AuthenticationAgent",
      method: "BeginAuthentication",
      parameters: GLib.Variant.newTuple([
        GLib.Variant.newString("org.hydatos.test"),
        GLib.Variant.newString("Authenticate for test"),
        GLib.Variant.newString(""),
        GLib.Variant.newArray(new GLib.VariantType("{ss}"), []),
        GLib.Variant.newString("cookie-1"),
        identities,
      ]),
      timeoutMs: 5000,
    }).pipe(Effect.result);
    const callFiber = yield* Effect.forkChild(authCall);

    const shown = yield* nextPrompt((prompt) => prompt?.cookie === "cookie-1");
    expect(shown?.message).toBe("Authenticate for test");

    yield* polkit.cancel("cookie-1");
    expect(yield* nextPrompt((prompt) => prompt === null)).toBeNull();

    // Cancelling answers the D-Bus BeginAuthentication call with Cancelled.
    const outcome = yield* Fiber.join(callFiber);
    expect(Result.isFailure(outcome)).toBe(true);

    yield* Scope.close(agentScope, Exit.void);
  }),
);
