import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as PolkitGi from "@gtkx/gi/polkit";
import * as PolkitAgent from "@gtkx/gi/polkitagent";
import {
  Context,
  Effect,
  FiberHandle,
  FiberSet,
  Layer,
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { getSystemBus } from "./dbus/client.ts";
import { type DBusInterfaceSpec, exportDBusObject } from "./dbus/server.ts";
import { Logind } from "./logind.ts";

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

/** An admin identity offered by Polkit for an authentication prompt. */
export type PolkitIdentityOption = {
  readonly uid: number;
  readonly name: string;
};

/** The active Polkit authentication prompt shown by the shell. */
export type PolkitPrompt = {
  readonly cookie: string;
  readonly message: string;
  readonly identities: ReadonlyArray<PolkitIdentityOption>;
  readonly error: string | null;
  readonly authenticating: boolean;
};

/** Pure FIFO queue of Polkit requests, keeping one prompt active at a time. */
export type PolkitQueueState = {
  readonly entries: ReadonlyArray<PolkitPrompt>;
};

/** Empty Polkit request queue. */
export const emptyPolkitQueue: PolkitQueueState = { entries: [] };

/** Returns the active prompt at the front of the queue, or null if empty. */
export function activePolkitPrompt(state: PolkitQueueState): PolkitPrompt | null {
  return state.entries[0] ?? null;
}

/** Appends a new authentication prompt to the queue. */
export function enqueuePolkitPrompt(
  state: PolkitQueueState,
  request: Omit<PolkitPrompt, "error" | "authenticating">,
): PolkitQueueState {
  return {
    entries: [...state.entries, { ...request, error: null, authenticating: false }],
  };
}

/** Marks the active prompt as authenticating or records a retry error. */
export function updatePolkitPrompt(
  state: PolkitQueueState,
  cookie: string,
  patch: { readonly authenticating: boolean; readonly error: string | null },
): PolkitQueueState {
  return {
    entries: state.entries.map((entry) => {
      if (entry.cookie !== cookie) {
        return entry;
      }

      return { ...entry, ...patch };
    }),
  };
}

/** Removes a completed or cancelled prompt from the queue. */
export function removePolkitPrompt(state: PolkitQueueState, cookie: string): PolkitQueueState {
  return {
    entries: state.entries.filter((entry) => entry.cookie !== cookie),
  };
}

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
>()("hydatos-shell/Polkit") {
  // Leaves `Logind` as a layer requirement for the shell (`runtime.ts`) to provide.
  static readonly layer = Layer.effect(
    Polkit,
    Effect.gen(function* () {
      const logind = yield* Logind;
      const queueRef = yield* SubscriptionRef.make<PolkitQueueState>(emptyPolkitQueue);
      const activeAuth = yield* FiberHandle.make<void>();
      const runCallback = yield* FiberSet.makeRuntime<never>();
      const invocations = new Map<string, Gio.DBusMethodInvocation>();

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
        const current = yield* SubscriptionRef.get(queueRef);

        for (const entry of current.entries) {
          finishInvocation(entry.cookie, "cancelled");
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
        const current = yield* SubscriptionRef.get(queueRef);
        const active = activePolkitPrompt(current);

        if (active === null || active.cookie !== cookie || active.authenticating) {
          return;
        }

        yield* SubscriptionRef.update(queueRef, (state) =>
          updatePolkitPrompt(state, cookie, { authenticating: true, error: null }),
        );
        yield* FiberHandle.run(activeAuth, runAuthSession(cookie, uid, password));
      });

      // Stays alive via `Effect.never` until interrupted so finalizers run in reverse order on
      // shutdown: cancel pending prompts -> unregister agent -> unexport D-Bus object.
      const runAgent = Effect.gen(function* () {
        const session = yield* logind.session;

        if (session === null) {
          return;
        }

        const bus = yield* getSystemBus;

        if (bus === null) {
          return;
        }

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

            invocations.set(cookie, invocation);
            runCallback(
              SubscriptionRef.update(queueRef, (state) =>
                enqueuePolkitPrompt(state, { cookie, message, identities }),
              ),
            );
          },
          CancelAuthentication: (parameters, invocation) => {
            const [cookie] = parameters.getChildValue(0).getString();
            invocation.returnValue(null);
            runCallback(cancel(cookie));
          },
        });

        const registered = yield* registerPolkitAgent(bus, session.sessionId);

        if (!registered) {
          return;
        }

        yield* Effect.addFinalizer(() => cancelAll);
        return yield* Effect.never;
      }).pipe(Effect.scoped);

      return Polkit.of({
        runAgent,
        prompt: SubscriptionRef.changes(queueRef).pipe(Stream.map(activePolkitPrompt)),
        submit,
        cancel,
      });
    }),
  );
}

const registerPolkitAgent = Effect.fn("Polkit.registerAgent")(function* (
  bus: Gio.DBusConnection,
  sessionId: string,
): Effect.fn.Return<boolean, never, Scope.Scope> {
  const locale = process.env.LC_ALL || process.env.LANG || "en_US.UTF-8";
  const subject = makeUnixSessionSubject(sessionId);

  return yield* Effect.acquireRelease(
    Effect.tryPromise(() =>
      bus.call(
        POLKIT_BUS_NAME,
        POLKIT_AUTHORITY_PATH,
        POLKIT_AUTHORITY_INTERFACE,
        "RegisterAuthenticationAgent",
        GLib.Variant.newTuple([
          subject,
          GLib.Variant.newString(locale),
          GLib.Variant.newString(POLKIT_AGENT_OBJECT_PATH),
        ]),
        null,
        Gio.DBusCallFlags.NONE,
        5_000,
      ),
    ).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logDebug(
          "Polkit agent not registered (another agent may own this session)",
          error,
        ).pipe(Effect.as(false)),
      ),
    ),
    (registered) => {
      if (!registered) {
        return Effect.void;
      }

      return Effect.tryPromise(() =>
        bus.call(
          POLKIT_BUS_NAME,
          POLKIT_AUTHORITY_PATH,
          POLKIT_AUTHORITY_INTERFACE,
          "UnregisterAuthenticationAgent",
          GLib.Variant.newTuple([
            makeUnixSessionSubject(sessionId),
            GLib.Variant.newString(POLKIT_AGENT_OBJECT_PATH),
          ]),
          null,
          Gio.DBusCallFlags.NONE,
          5_000,
        ),
      ).pipe(Effect.ignore);
    },
  );
});

function verifyWithPolkitSession(
  cookie: string,
  uid: number,
  password: string,
): Effect.Effect<{ readonly authorized: boolean; readonly error: string | null }> {
  return Effect.callback((resume) => {
    const identity = PolkitGi.UnixUser.new(uid);
    const session = PolkitAgent.Session.new(identity, cookie);
    const handlerIds: Array<bigint> = [];
    let lastError: string | null = null;
    let finished = false;

    const disconnect = () => {
      for (const id of handlerIds) {
        GObject.signalHandlerDisconnect(session, id);
      }

      handlerIds.length = 0;
    };

    handlerIds.push(
      session.connect("request", () => {
        session.response(password);
      }),
      session.connect("show-error", (text) => {
        if (text.trim().length > 0) {
          lastError = text.trim();
        }
      }),
      session.connect("completed", (gainedAuthorization) => {
        finished = true;
        disconnect();
        resume(Effect.succeed({ authorized: gainedAuthorization, error: lastError }));
      }),
    );

    session.initiate();

    return Effect.sync(() => {
      disconnect();

      if (!finished) {
        session.cancel();
      }
    });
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
