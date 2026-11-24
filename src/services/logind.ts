import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, Layer, Queue, Stream } from "effect";
import { getSystemBus, subscribeDBusSignal } from "./dbus.ts";

const LOGIND_BUS_NAME = "org.freedesktop.login1";
const LOGIND_MANAGER_PATH = "/org/freedesktop/login1";
const LOGIND_MANAGER_INTERFACE = "org.freedesktop.login1.Manager";
const LOGIND_SESSION_INTERFACE = "org.freedesktop.login1.Session";
const LOGIND_USER_PATH = "/org/freedesktop/login1/user/self";
const LOGIND_USER_INTERFACE = "org.freedesktop.login1.User";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";

/** The user's active graphical login session from systemd-logind. */
export type LogindSession = {
  readonly sessionId: string;
  readonly objectPath: string;
};

/** Session-level lock/unlock signal emitted by logind. */
export type LockEvent = "lock" | "unlock";

const resolveDisplaySession: Effect.Effect<LogindSession | null> = Effect.gen(function* () {
  const bus = yield* getSystemBus;

  if (bus === null) {
    return fallbackSessionFromEnv();
  }

  return yield* Effect.tryPromise(async () => {
    const reply = await bus.call(
      LOGIND_BUS_NAME,
      LOGIND_USER_PATH,
      PROPERTIES_INTERFACE,
      "Get",
      GLib.Variant.newTuple([
        GLib.Variant.newString(LOGIND_USER_INTERFACE),
        GLib.Variant.newString("Display"),
      ]),
      new GLib.VariantType("(v)"),
      Gio.DBusCallFlags.NONE,
      5_000,
    );
    const displayTuple = reply.getChildValue(0).getVariant();
    const [sessionId] = displayTuple.getChildValue(0).getString();
    const [objectPath] = displayTuple.getChildValue(1).getString();

    if (sessionId.length === 0 || objectPath.length === 0) {
      return null;
    }

    return { sessionId, objectPath };
  }).pipe(Effect.orElseSucceed(() => fallbackSessionFromEnv()));
});

/** Talks to systemd-logind on the system bus for the active session and lock signals. */
export class Logind extends Context.Service<
  Logind,
  {
    /** Resolves the user's graphical display session, or null when logind is unavailable. */
    readonly session: Effect.Effect<LogindSession | null>;
    /** Stream of lock/unlock requests from logind (Lock, Unlock, PrepareForSleep). */
    readonly lockEvents: Stream.Stream<LockEvent>;
  }
>()("hydatos-shell/Logind") {
  static readonly layer = Layer.succeed(
    Logind,
    Logind.of({
      session: resolveDisplaySession,
      lockEvents: watchLockEvents(resolveDisplaySession),
    }),
  );
}

function fallbackSessionFromEnv(): LogindSession | null {
  const sessionId = process.env.XDG_SESSION_ID;

  if (sessionId === undefined || sessionId.length === 0) {
    return null;
  }

  return {
    sessionId,
    objectPath: `/org/freedesktop/login1/session/_${hexEscapeSessionId(sessionId)}`,
  };
}

function hexEscapeSessionId(sessionId: string): string {
  // systemd-logind encodes the first character of a session object path as `_<hex>`.
  const firstCode = sessionId.codePointAt(0);

  if (firstCode === undefined) {
    return "";
  }

  return `${firstCode.toString(16)}${sessionId.slice(1)}`;
}

function watchLockEvents(
  resolveSession: Effect.Effect<LogindSession | null>,
): Stream.Stream<LockEvent> {
  return Stream.callback<LockEvent>((queue) =>
    Effect.gen(function* () {
      const bus = yield* getSystemBus;

      if (bus === null) {
        return;
      }

      yield* subscribeDBusSignal(
        bus,
        {
          sender: LOGIND_BUS_NAME,
          interfaceName: LOGIND_MANAGER_INTERFACE,
          member: "PrepareForSleep",
          objectPath: LOGIND_MANAGER_PATH,
        },
        (parameters) => {
          const goingToSleep = parameters.getChildValue(0).getBoolean();

          if (goingToSleep) {
            Queue.offerUnsafe(queue, "lock");
          }
        },
      );

      const session = yield* resolveSession;

      if (session === null) {
        return;
      }

      yield* subscribeDBusSignal(
        bus,
        {
          sender: LOGIND_BUS_NAME,
          interfaceName: LOGIND_SESSION_INTERFACE,
          member: "Lock",
          objectPath: session.objectPath,
        },
        () => {
          Queue.offerUnsafe(queue, "lock");
        },
      );

      yield* subscribeDBusSignal(
        bus,
        {
          sender: LOGIND_BUS_NAME,
          interfaceName: LOGIND_SESSION_INTERFACE,
          member: "Unlock",
          objectPath: session.objectPath,
        },
        () => {
          Queue.offerUnsafe(queue, "unlock");
        },
      );
    }),
  );
}
