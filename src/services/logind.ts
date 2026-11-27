import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, Layer, Queue, Schema, Stream } from "effect";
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

/** A call to systemd-logind failed, or logind isn't reachable. */
export class LogindCallFailed extends Schema.TaggedError<
  LogindCallFailed,
  { readonly brand: unique symbol }
>()("LogindCallFailed", {
  message: Schema.String,
}) {}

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

const setBrightness = Effect.fn("Logind.setBrightness")(function* (
  subsystem: string,
  device: string,
  value: number,
) {
  const bus = yield* getSystemBus;
  const session = yield* resolveDisplaySession;

  if (bus === null || session === null) {
    return yield* new LogindCallFailed({ message: "No logind session to set brightness through" });
  }

  yield* Effect.tryPromise({
    try: () =>
      bus.call(
        LOGIND_BUS_NAME,
        session.objectPath,
        LOGIND_SESSION_INTERFACE,
        "SetBrightness",
        GLib.Variant.newTuple([
          GLib.Variant.newString(subsystem),
          GLib.Variant.newString(device),
          GLib.Variant.newUint32(value),
        ]),
        null,
        Gio.DBusCallFlags.NONE,
        5_000,
      ),
    catch: (error) =>
      new LogindCallFailed({ message: error instanceof Error ? error.message : String(error) }),
  });
});

const suspend: Effect.Effect<void, LogindCallFailed> = Effect.gen(function* () {
  const bus = yield* getSystemBus;

  if (bus === null) {
    return yield* new LogindCallFailed({ message: "No system bus to suspend through" });
  }

  yield* Effect.tryPromise({
    try: () =>
      bus.call(
        LOGIND_BUS_NAME,
        LOGIND_MANAGER_PATH,
        LOGIND_MANAGER_INTERFACE,
        "Suspend",
        // `interactive` is false: the shell never asks polkit for a password to suspend.
        GLib.Variant.newTuple([GLib.Variant.newBoolean(false)]),
        null,
        Gio.DBusCallFlags.NONE,
        5_000,
      ),
    catch: (error) =>
      new LogindCallFailed({ message: error instanceof Error ? error.message : String(error) }),
  });
}).pipe(Effect.withSpan("Logind.suspend"));

/** Talks to systemd-logind on the system bus for the session, lock signals, brightness and suspend. */
export class Logind extends Context.Service<
  Logind,
  {
    /** Resolves the user's graphical display session, or null when logind is unavailable. */
    readonly session: Effect.Effect<LogindSession | null>;
    /** Stream of lock/unlock requests from logind (Lock, Unlock, PrepareForSleep). */
    readonly lockEvents: Stream.Stream<LockEvent>;
    /**
     * Sets a device's raw brightness through the display session, such as subsystem `backlight`
     * and device `intel_backlight`. logind writes the sysfs file, so the shell needs no root.
     */
    readonly setBrightness: (
      subsystem: string,
      device: string,
      value: number,
    ) => Effect.Effect<void, LogindCallFailed>;
    /** Suspends the machine, as long as polkit allows it without a password. */
    readonly suspend: Effect.Effect<void, LogindCallFailed>;
  }
>()("hydatos-shell/Logind") {
  static readonly layer = Layer.succeed(
    Logind,
    Logind.of({
      session: resolveDisplaySession,
      lockEvents: watchLockEvents(resolveDisplaySession),
      setBrightness,
      suspend,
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
