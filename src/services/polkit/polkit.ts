import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as PolkitGi from "@gtkx/gi/polkit";
import * as PolkitAgent from "@gtkx/gi/polkitagent";
import { Context, Effect, FiberHandle, Layer, Queue, Stream, SubscriptionRef } from "effect";
import {
  callDBus,
  getSystemBus,
  nameOwnerChanged,
  startDBusService,
  subscribeDBusSignal,
} from "../dbus/client.ts";
import { exportDBusObject } from "../dbus/server.ts";
import type { DBusInterfaceSpec } from "../dbus/server.ts";
import { Logind } from "../logind.ts";
import {
  activePolkitPrompt,
  emptyPolkitQueue,
  enqueuePolkitPrompt,
  removePolkitPrompt,
  updatePolkitPrompt,
} from "./queue.ts";
import type { PolkitIdentityOption, PolkitPrompt, PolkitQueueState } from "./queue.ts";

const POLKIT_BUS_NAME = "org.freedesktop.PolicyKit1";
const POLKIT_AUTHORITY_PATH = "/org/freedesktop/PolicyKit1/Authority";
const POLKIT_AUTHORITY_INTERFACE = "org.freedesktop.PolicyKit1.Authority";
const POLKIT_AGENT_INTERFACE = "org.freedesktop.PolicyKit1.AuthenticationAgent";
const POLKIT_AGENT_OBJECT_PATH = "/org/hydatos/PolkitAgent";
const POLKIT_CANCELLED_ERROR = "org.freedesktop.PolicyKit1.Error.Cancelled";

/** Exported D-Bus contract for `org.freedesktop.PolicyKit1.AuthenticationAgent`. */
export const polkitAgentInterface = {
  name: POLKIT_AGENT_INTERFACE,
  methods: [
    {
      name: "BeginAuthentication",
      args: [
        { name: "action_id", type: "s", direction: "in" },
        { name: "message", type: "s", direction: "in" },
        { name: "icon_name", type: "s", direction: "in" },
        { name: "details", type: "a{ss}", direction: "in" },
        { name: "cookie", type: "s", direction: "in" },
        { name: "identities", type: "a(sa{sv})", direction: "in" },
      ],
    },
    {
      name: "CancelAuthentication",
      args: [{ name: "cookie", type: "s", direction: "in" }],
    },
  ],
} as const satisfies DBusInterfaceSpec;

type AgentEvent =
  | {
      readonly kind: "begin";
      readonly cookie: string;
      readonly message: string;
      readonly identities: ReadonlyArray<PolkitIdentityOption>;
      readonly invocation: Gio.DBusMethodInvocation;
    }
  | { readonly kind: "cancel"; readonly cookie: string }
  | { readonly kind: "reset"; readonly owner: string | null };

const makePolkit = Effect.fnUntraced(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
  options?: { readonly activateService?: boolean },
) {
  const logind = yield* Logind;
  const queueRef = yield* SubscriptionRef.make<PolkitQueueState>(emptyPolkitQueue);
  const activeAuth = yield* FiberHandle.make<void>();
  const invocations = new Map<string, Gio.DBusMethodInvocation>();
  const activateService = options?.activateService ?? true;

  const finishInvocation = (cookie: string, outcome: "ok" | "cancelled") => {
    const invocation = invocations.get(cookie);

    if (invocation === undefined) {
      return;
    }

    invocations.delete(cookie);

    if (outcome === "ok") {
      invocation.returnValue(null);
      return;
    }

    invocation.returnDbusError(POLKIT_CANCELLED_ERROR, "Authentication cancelled");
  };

  const cancel = Effect.fn("Polkit.cancel")(function* (cookie: string) {
    const current = yield* SubscriptionRef.get(queueRef);

    if (activePolkitPrompt(current)?.cookie === cookie) {
      yield* FiberHandle.clear(activeAuth);
    }

    finishInvocation(cookie, "cancelled");
    yield* SubscriptionRef.update(queueRef, (state) => removePolkitPrompt(state, cookie));
  });

  const cancelAll = Effect.gen(function* () {
    yield* FiberHandle.clear(activeAuth);

    for (const cookie of invocations.keys()) {
      finishInvocation(cookie, "cancelled");
    }

    yield* SubscriptionRef.set(queueRef, emptyPolkitQueue);
  });

  const runAuthSession = Effect.fn("Polkit.runAuthSession")(function* (
    cookie: string,
    uid: number,
    password: string,
  ) {
    const result = yield* verifyWithPolkitSession(cookie, uid, password);

    if (result.authorized) {
      finishInvocation(cookie, "ok");
      yield* SubscriptionRef.update(queueRef, (state) => removePolkitPrompt(state, cookie));
      return;
    }

    yield* SubscriptionRef.update(queueRef, (state) =>
      updatePolkitPrompt(state, cookie, {
        authenticating: false,
        error: result.error ?? "Sorry, that didn't work. Please try again.",
      }),
    );
  });

  const submit = Effect.fn("Polkit.submit")(function* (
    cookie: string,
    uid: number,
    password: string,
  ) {
    const accepted = yield* SubscriptionRef.modify(queueRef, (state) => {
      const active = activePolkitPrompt(state);

      if (active === null || active.cookie !== cookie || active.authenticating) {
        return [false, state] as const;
      }

      return [
        true,
        updatePolkitPrompt(state, cookie, { authenticating: true, error: null }),
      ] as const;
    });

    if (!accepted) {
      return;
    }

    yield* FiberHandle.run(activeAuth, runAuthSession(cookie, uid, password));
  });

  // Stays alive until interrupted so finalizers run in reverse order on shutdown:
  // cancel pending prompts -> unregister agent -> unexport D-Bus object.
  const runAgent = Effect.gen(function* () {
    const session = yield* logind.session;

    if (session === null) {
      return;
    }

    const bus = yield* connect;

    if (bus === null) {
      return;
    }

    let registeredOwner: string | null = null;
    const register = (activate: boolean) =>
      Effect.gen(function* () {
        // The bus starts polkitd on demand, and the agent can only register with it running. A
        // polkitd started some other way registers the agent all the same.
        if (activate) {
          yield* startDBusService(bus, POLKIT_BUS_NAME).pipe(Effect.ignore);
        }

        const owner = yield* getNameOwner(bus, POLKIT_BUS_NAME);

        if (owner === null || owner === registeredOwner) {
          return;
        }

        // Record the owner before sending the call so a stop while the reply is in flight still
        // unregisters; clear it again if polkitd rejects the registration.
        registeredOwner = owner;
        const ok = yield* registerWithAuthority(bus, session.sessionId);

        if (!ok && registeredOwner === owner) {
          registeredOwner = null;
        }
      });

    const events = yield* Queue.unbounded<AgentEvent>();
    const handleEvent = (event: AgentEvent) => {
      if (event.kind === "reset") {
        // Ignore the NameOwnerChanged from our own bus activation when we already registered
        // with that exact polkitd instance.
        if (event.owner !== null && event.owner !== "" && event.owner === registeredOwner) {
          return Effect.void;
        }

        registeredOwner = null;
        return Effect.yieldNow.pipe(
          Effect.andThen(cancelAll),
          Effect.andThen(
            event.owner === "" ? Effect.void : register(activateService && event.owner === null),
          ),
        );
      }

      if (event.kind === "cancel") {
        return cancel(event.cookie);
      }

      // Cancel any stale invocation with the same cookie so it never hangs unanswered.
      finishInvocation(event.cookie, "cancelled");
      invocations.set(event.cookie, event.invocation);
      return SubscriptionRef.update(queueRef, (state) =>
        enqueuePolkitPrompt(state, {
          cookie: event.cookie,
          message: event.message,
          identities: event.identities,
        }),
      );
    };

    yield* exportDBusObject(bus, POLKIT_AGENT_OBJECT_PATH, polkitAgentInterface, {
      BeginAuthentication: (parameters, invocation) => {
        const [message] = parameters.getChildValue(1).getString();
        const [cookie] = parameters.getChildValue(4).getString();
        const identities = parseUnixUserIdentities(parameters.getChildValue(5));

        if (identities.length === 0) {
          invocation.returnDbusError(
            POLKIT_CANCELLED_ERROR,
            "No supported user identities offered",
          );
          return;
        }

        Queue.offerUnsafe(events, { kind: "begin", cookie, message, identities, invocation });
      },
      CancelAuthentication: (parameters, invocation) => {
        const [cookie] = parameters.getChildValue(0).getString();
        invocation.returnValue(null);
        Queue.offerUnsafe(events, { kind: "cancel", cookie });
      },
    });

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* cancelAll;

        if (registeredOwner !== null) {
          yield* unregisterWithAuthority(bus, session.sessionId);
        }
      }),
    );

    // Forked after the unregister finalizer so shutdown stops the consumer before cancelling
    // prompts and unregistering, preventing a queued event from running afterwards.
    yield* Stream.fromQueue(events).pipe(Stream.runForEach(handleEvent), Effect.forkScoped);

    // Subscribe before the first registration so an early polkitd restart is never missed.
    yield* subscribeDBusSignal(bus, nameOwnerChanged(POLKIT_BUS_NAME), (parameters) => {
      const [, , newOwner] = parameters.deepUnpack<"(sss)">();
      Queue.offerUnsafe(events, { kind: "reset", owner: newOwner });
    });

    Queue.offerUnsafe(events, { kind: "reset", owner: null });

    return yield* Effect.never;
  }).pipe(Effect.scoped);

  return Polkit.of({
    runAgent,
    prompt: SubscriptionRef.changes(queueRef).pipe(Stream.map(activePolkitPrompt)),
    submit,
    cancel,
  });
});

/** Runs an in-process Polkit authentication agent for the current graphical session. */
export class Polkit extends Context.Service<
  Polkit,
  {
    /** Exports the agent on the system D-Bus and registers it with polkitd until interrupted. */
    readonly runAgent: Effect.Effect<void>;
    /** The active authentication prompt, or null when idle. */
    readonly prompt: Stream.Stream<PolkitPrompt | null>;
    /** Submits a password response for the active prompt and identity UID. */
    readonly submit: (cookie: string, uid: number, password: string) => Effect.Effect<void>;
    /** Cancels a pending authentication prompt. */
    readonly cancel: (cookie: string) => Effect.Effect<void>;
  }
>()("hydatos-desktop/services/polkit/polkit") {
  /** Registers the agent on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(Polkit, makePolkit(Effect.succeed(bus), { activateService: false }));
  }

  // Leaves `Logind` as a layer requirement for the shell (`runtime.ts`) to provide.
  static readonly layer = Layer.effect(Polkit, makePolkit(getSystemBus));
}

/** polkit's authority, which the shell registers its agent with. */
const polkitAuthority = {
  busName: POLKIT_BUS_NAME,
  objectPath: POLKIT_AUTHORITY_PATH,
  interfaceName: POLKIT_AUTHORITY_INTERFACE,
  timeoutMs: 5000,
} as const;

const getNameOwner = (bus: Gio.DBusConnection, name: string) =>
  callDBus(bus, {
    busName: "org.freedesktop.DBus",
    objectPath: "/org/freedesktop/DBus",
    interfaceName: "org.freedesktop.DBus",
    method: "GetNameOwner",
    parameters: GLib.Variant.newTuple([GLib.Variant.newString(name)]),
  }).pipe(
    Effect.map((reply) => reply.getChildValue(0).getString()[0]),
    Effect.orElseSucceed(() => null),
  );

const registerWithAuthority = Effect.fn("Polkit.registerAgent")(function* (
  bus: Gio.DBusConnection,
  sessionId: string,
) {
  const locale = process.env.LC_ALL || process.env.LANG || "en_US.UTF-8";
  const subject = makeUnixSessionSubject(sessionId);

  return yield* callDBus(bus, {
    ...polkitAuthority,
    method: "RegisterAuthenticationAgent",
    parameters: GLib.Variant.newTuple([
      subject,
      GLib.Variant.newString(locale),
      GLib.Variant.newString(POLKIT_AGENT_OBJECT_PATH),
    ]),
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logDebug(
        "Polkit agent not registered (another agent may own this session)",
        error,
      ).pipe(Effect.as(false)),
    ),
  );
});

const unregisterWithAuthority = (bus: Gio.DBusConnection, sessionId: string) =>
  callDBus(bus, {
    ...polkitAuthority,
    method: "UnregisterAuthenticationAgent",
    parameters: GLib.Variant.newTuple([
      makeUnixSessionSubject(sessionId),
      GLib.Variant.newString(POLKIT_AGENT_OBJECT_PATH),
    ]),
  }).pipe(Effect.ignore);

function verifyWithPolkitSession(
  cookie: string,
  uid: number,
  password: string,
): Effect.Effect<{ readonly authorized: boolean; readonly error: string | null }> {
  return Effect.gen(function* () {
    const identity = PolkitGi.UnixUser.new(uid);
    const session = PolkitAgent.Session.new(identity, cookie);
    const handlerIds: Array<bigint> = [];
    let lastError: string | null = null;
    let answered = false;
    let finished = false;

    const disconnect = () => {
      for (const id of handlerIds) {
        GObject.signalHandlerDisconnect(session, id);
      }

      handlerIds.length = 0;
    };

    const result = yield* Effect.callback<{
      readonly authorized: boolean;
      readonly error: string | null;
    }>((resume) => {
      handlerIds.push(
        session.connect("request", (_request, echoOn) => {
          // Answer only the first hidden prompt so modules that re-prompt on failure (such as
          // `pam_systemd_home`) don't replay a wrong password and trip rate limits in one try.
          if (echoOn || answered) {
            session.cancel();
            return;
          }

          answered = true;
          session.response(password);
        }),
        session.connect("show-error", (text) => {
          if (text.trim().length > 0) {
            lastError = text.trim();
          }
        }),
        session.connect("completed", (gainedAuthorization) => {
          finished = true;
          resume(Effect.succeed({ authorized: gainedAuthorization, error: lastError }));
        }),
      );

      session.initiate();

      return Effect.yieldNow.pipe(
        Effect.andThen(
          Effect.sync(() => {
            disconnect();

            if (!finished) {
              session.cancel();
            }
          }),
        ),
      );
    }).pipe(
      // Yield out of the `completed` signal before disconnecting handlers on the session.
      Effect.ensuring(Effect.yieldNow.pipe(Effect.andThen(Effect.sync(disconnect)))),
    );

    return result;
  });
}

function makeUnixSessionSubject(sessionId: string): GLib.Variant {
  const details = GLib.Variant.newArray(new GLib.VariantType("{sv}"), [
    GLib.Variant.newDictEntry(
      GLib.Variant.newString("session-id"),
      GLib.Variant.newVariant(GLib.Variant.newString(sessionId)),
    ),
  ]);

  return GLib.Variant.newTuple([GLib.Variant.newString("unix-session"), details]);
}

function parseUnixUserIdentities(
  identitiesVariant: GLib.Variant,
): ReadonlyArray<PolkitIdentityOption> {
  const count = identitiesVariant.nChildren();
  const result: Array<PolkitIdentityOption> = [];

  for (let index = 0; index < count; index++) {
    const item = identitiesVariant.getChildValue(index);
    const [kind] = item.getChildValue(0).getString();

    if (kind !== "unix-user") {
      continue;
    }

    const details = item.getChildValue(1);
    const uidVariant = new GLib.VariantDict(details).lookupValue("uid", new GLib.VariantType("u"));

    if (uidVariant === null) {
      continue;
    }

    const uid = uidVariant.getUint32();
    const name = resolveUserName(uid);
    result.push({ uid, name });
  }

  return result;
}

function resolveUserName(uid: number): string {
  const user = PolkitGi.UnixUser.new(uid);

  if (user instanceof PolkitGi.UnixUser) {
    return user.getName() ?? String(uid);
  }

  return String(uid);
}
