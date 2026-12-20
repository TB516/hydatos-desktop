import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Context, Effect, Exit, Layer, Queue, Schema, Scope, Stream } from "effect";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect FileSystem does not close raw POSIX file descriptors stolen from a D-Bus UnixFDList.
import { closeSync } from "node:fs";
import {
  callDBus,
  callDBusWithUnixFdList,
  getSessionBus,
  getSystemBus,
  nameOwnerChanged,
  propertiesChanged,
  subscribeDBusSignal,
  PROPERTIES_INTERFACE,
} from "./dbus/client.ts";

const LOGIND_BUS_NAME = "org.freedesktop.login1";
const LOGIND_MANAGER_PATH = "/org/freedesktop/login1";
const LOGIND_MANAGER_INTERFACE = "org.freedesktop.login1.Manager";
const LOGIND_SESSION_INTERFACE = "org.freedesktop.login1.Session";
const LOGIND_USER_PATH = "/org/freedesktop/login1/user/self";
const LOGIND_USER_INTERFACE = "org.freedesktop.login1.User";
const LOGIND_TIMEOUT_MS = 5000;

/** The user's active graphical login session from systemd-logind. */
export type LogindSession = {
  readonly sessionId: string;
  readonly objectPath: string;
};

/**
 * Session-level lock/unlock signal emitted by logind. A `sleep` event comes from
 * `PrepareForSleep(true)` while the shell holds a `delay` sleep inhibitor; callers lock the
 * session and run `release` so logind can proceed with suspending.
 */
export type LockEvent =
  | "lock"
  | "unlock"
  | { readonly kind: "sleep"; readonly release: Effect.Effect<void> };

/** A call to systemd-logind failed, or logind isn't reachable. */
export class LogindCallFailed extends Schema.TaggedError<
  LogindCallFailed,
  { readonly brand: unique symbol }
>()("LogindCallFailed", {
  message: Schema.String,
}) {}

/** The user's display session from logind on `bus`, else from the environment. */
const displaySession = Effect.fnUntraced(function* (bus: Gio.DBusConnection | null) {
  if (bus === null) {
    return fallbackSessionFromEnv();
  }

  const { sessionId, objectPath } = yield* callDBus(
    bus,
    {
      busName: LOGIND_BUS_NAME,
      objectPath: LOGIND_USER_PATH,
      interfaceName: PROPERTIES_INTERFACE,
      method: "Get",
      parameters: new GLib.Variant("(ss)", [LOGIND_USER_INTERFACE, "Display"]),
      replyType: "(v)",
      timeoutMs: LOGIND_TIMEOUT_MS,
    },
    (reply) => {
      const display = reply.getChildValue(0).getVariant();
      const [sessionId] = display.getChildValue(0).getString();
      const [objectPath] = display.getChildValue(1).getString();
      return { sessionId, objectPath };
    },
  );

  if (sessionId.length === 0 || objectPath.length === 0) {
    return null;
  }

  return { sessionId, objectPath };
}, Effect.orElseSucceed(fallbackSessionFromEnv));

const resolveDisplaySession = getSystemBus.pipe(
  Effect.flatMap(displaySession),
  Effect.withSpan("Logind.session"),
);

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

  yield* callDBus(bus, {
    busName: LOGIND_BUS_NAME,
    objectPath: session.objectPath,
    interfaceName: LOGIND_SESSION_INTERFACE,
    method: "SetBrightness",
    parameters: new GLib.Variant("(ssu)", [subsystem, device, value]),
    timeoutMs: LOGIND_TIMEOUT_MS,
  }).pipe(Effect.mapError((error) => new LogindCallFailed({ message: error.message })));
});

/**
 * Reads the display session's `LockedHint` from logind on the bus from `connect`, which tests
 * point at their private bus. False without logind or a session, so a missing logind never
 * locks the screen.
 */
export const readLockedHint = Effect.fn("Logind.lockedHint")(
  function* (connect: Effect.Effect<Gio.DBusConnection | null>) {
    const bus = yield* connect;

    if (bus === null) {
      return false;
    }

    const session = yield* displaySession(bus);

    if (session === null) {
      return false;
    }

    return yield* callDBus(
      bus,
      {
        busName: LOGIND_BUS_NAME,
        objectPath: session.objectPath,
        interfaceName: PROPERTIES_INTERFACE,
        method: "Get",
        parameters: new GLib.Variant("(ss)", [LOGIND_SESSION_INTERFACE, "LockedHint"]),
        replyType: "(v)",
        timeoutMs: LOGIND_TIMEOUT_MS,
      },
      (reply) => reply.getChildValue(0).getVariant().getBoolean(),
    );
  },
  Effect.catch((error) =>
    Effect.logWarning("Reading logind's LockedHint failed", Cause.fail(error)).pipe(
      Effect.as(false),
    ),
  ),
);

/**
 * Tells logind whether the display session is locked (`Session.SetLockedHint`) on the bus from
 * `connect`, which tests point at their private bus.
 */
export const setLockedHint = Effect.fn("Logind.setLockedHint")(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
  locked: boolean,
) {
  const bus = yield* connect;

  if (bus === null) {
    return yield* new LogindCallFailed({ message: "No system bus to set LockedHint on" });
  }

  const session = yield* displaySession(bus);

  if (session === null) {
    return yield* new LogindCallFailed({ message: "No logind session to set LockedHint on" });
  }

  yield* callDBus(bus, {
    busName: LOGIND_BUS_NAME,
    objectPath: session.objectPath,
    interfaceName: LOGIND_SESSION_INTERFACE,
    method: "SetLockedHint",
    parameters: new GLib.Variant("(b)", [locked]),
    timeoutMs: LOGIND_TIMEOUT_MS,
  }).pipe(Effect.mapError((error) => new LogindCallFailed({ message: error.message })));
});

/**
 * Logs out by stopping `graphical-session.target` in the user's systemd manager, like niri's own
 * quit. The compositor's unit is bound to that target, so it exits, and its session script then
 * cleans up and ends the login. logind's `Session.Terminate` would only kill the login's
 * processes, leaving the compositor's unit running, so the next login would find a session
 * already running and give up.
 */
const logout: Effect.Effect<void, LogindCallFailed> = Effect.gen(function* () {
  const bus = yield* getSessionBus;

  if (bus === null) {
    return yield* new LogindCallFailed({ message: "No session bus to log out through" });
  }

  yield* callDBus(bus, {
    busName: "org.freedesktop.systemd1",
    objectPath: "/org/freedesktop/systemd1",
    interfaceName: "org.freedesktop.systemd1.Manager",
    method: "StopUnit",
    parameters: new GLib.Variant("(ss)", ["graphical-session.target", "replace"]),
    timeoutMs: LOGIND_TIMEOUT_MS,
  }).pipe(Effect.mapError((error) => new LogindCallFailed({ message: error.message })));
}).pipe(Effect.withSpan("Logind.logout"));

/**
 * Calls a Manager method that takes only `interactive`, such as `Suspend`. It's false, so the
 * shell never asks polkit for a password.
 */
const callManager = Effect.fnUntraced(function* (method: string) {
  const bus = yield* getSystemBus;

  if (bus === null) {
    return yield* new LogindCallFailed({ message: `No system bus to call ${method} through` });
  }

  yield* callDBus(bus, {
    busName: LOGIND_BUS_NAME,
    objectPath: LOGIND_MANAGER_PATH,
    interfaceName: LOGIND_MANAGER_INTERFACE,
    method,
    parameters: new GLib.Variant("(b)", [false]),
    timeoutMs: LOGIND_TIMEOUT_MS,
  }).pipe(Effect.mapError((error) => new LogindCallFailed({ message: error.message })));
});

/**
 * Talks to systemd-logind on the system bus for the session, lock signals, brightness, and
 * suspending, rebooting and powering off. Logging out goes through the user's systemd manager.
 */
export class Logind extends Context.Service<
  Logind,
  {
    /** Resolves the user's graphical display session, or null when logind is unavailable. */
    readonly session: Effect.Effect<LogindSession | null>;
    /** Stream of lock/unlock requests from logind (Lock, Unlock, PrepareForSleep). */
    readonly lockEvents: Stream.Stream<LockEvent>;
    /**
     * The display session's `LockedHint`: whether it was left locked, such as by a shell that
     * crashed or restarted while locked. False without logind.
     */
    readonly lockedHint: Effect.Effect<boolean>;
    /** Tells logind whether the display session is locked, for `loginctl` and other desktop parts. */
    readonly setLockedHint: (locked: boolean) => Effect.Effect<void, LogindCallFailed>;
    /**
     * Whether an app holds a `sleep` inhibitor lock in block mode, from logind's
     * `BlockInhibited`, then each change. False without logind, so nothing waits on it forever.
     */
    readonly sleepInhibited: Stream.Stream<boolean>;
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
    /** Reboots the machine, as long as polkit allows it without a password. */
    readonly reboot: Effect.Effect<void, LogindCallFailed>;
    /** Powers the machine off, as long as polkit allows it without a password. */
    readonly powerOff: Effect.Effect<void, LogindCallFailed>;
    /** Logs the user out by stopping the graphical session in their systemd manager. */
    readonly logout: Effect.Effect<void, LogindCallFailed>;
  }
>()("hydatos-desktop/services/logind") {
  static readonly layer = Layer.succeed(
    Logind,
    Logind.of({
      session: resolveDisplaySession,
      lockEvents: watchLockEvents(getSystemBus),
      lockedHint: readLockedHint(getSystemBus),
      setLockedHint: (locked) => setLockedHint(getSystemBus, locked),
      sleepInhibited: watchSleepInhibited(getSystemBus),
      setBrightness,
      suspend: callManager("Suspend").pipe(Effect.withSpan("Logind.suspend")),
      reboot: callManager("Reboot").pipe(Effect.withSpan("Logind.reboot")),
      powerOff: callManager("PowerOff").pipe(Effect.withSpan("Logind.powerOff")),
      logout,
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

/**
 * Takes a `delay` sleep inhibitor lock from logind on `bus` for the current scope, closing the
 * file descriptor as soon as the scope closes so logind can proceed with suspending.
 */
function acquireSleepDelayLock(bus: Gio.DBusConnection): Effect.Effect<void, never, Scope.Scope> {
  return Effect.uninterruptibleMask((restore) =>
    restore(
      callDBusWithUnixFdList(
        bus,
        {
          busName: LOGIND_BUS_NAME,
          objectPath: LOGIND_MANAGER_PATH,
          interfaceName: LOGIND_MANAGER_INTERFACE,
          method: "Inhibit",
          parameters: new GLib.Variant("(ssss)", [
            "sleep",
            "Hydatos Shell",
            "Lock the screen before suspending",
            "delay",
          ]),
          replyType: "(h)",
          timeoutMs: LOGIND_TIMEOUT_MS,
        },
        (reply, fdList) => ({ handleIndex: reply.getChildValue(0).getHandle(), fdList }),
      ),
    ).pipe(
      Effect.flatMap(({ handleIndex, fdList }) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (fdList === null) {
              return null;
            }

            const fds = fdList.stealFds();
            const kept = fds[handleIndex] ?? null;

            for (const [index, fd] of fds.entries()) {
              if (index !== handleIndex) {
                closeSync(fd);
              }
            }

            return kept;
          }),
          (fd) =>
            Effect.sync(() => {
              if (fd !== null) {
                closeSync(fd);
              }
            }),
        ),
      ),
      Effect.asVoid,
      Effect.catch((error) =>
        Effect.logDebug("Couldn't take a sleep delay lock from logind", Cause.fail(error)),
      ),
    ),
  );
}

/**
 * Watches logind's `PrepareForSleep`, `Lock`, and `Unlock` signals on the bus from `connect`,
 * holding a `sleep` `delay` inhibitor while subscribed so logind waits for the shell to lock the
 * screen before suspending. Re-acquires the inhibitor after resume or a logind restart.
 */
export function watchLockEvents(
  connect: Effect.Effect<Gio.DBusConnection | null>,
): Stream.Stream<LockEvent> {
  return Stream.callback<LockEvent>((queue) =>
    Effect.gen(function* () {
      const bus = yield* connect;

      if (bus === null) {
        return;
      }

      const scope = yield* Scope.Scope;
      let delayScope: Scope.Closeable | null = null;
      let sleeping = false;
      const rearmRequests = yield* Queue.sliding<void>(1);
      const requestArm = () => {
        Queue.offerUnsafe(rearmRequests, undefined);
      };

      const armDelayLock = Effect.gen(function* () {
        if (sleeping) {
          return;
        }

        const previous = delayScope;
        const next = yield* Scope.fork(scope);
        delayScope = next;

        if (previous !== null) {
          yield* Scope.close(previous, Exit.void);
        }

        yield* acquireSleepDelayLock(bus).pipe(Scope.provide(next), Effect.forkIn(next));
      });

      yield* Stream.fromQueue(rearmRequests).pipe(
        Stream.runForEach(() => Effect.yieldNow.pipe(Effect.andThen(armDelayLock))),
        Effect.forkScoped,
      );

      yield* subscribeDBusSignal(bus, nameOwnerChanged(LOGIND_BUS_NAME), (parameters) => {
        const [, , newOwner] = parameters.deepUnpack<"(sss)">();

        if (newOwner !== "") {
          sleeping = false;
          requestArm();
        }
      });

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
            sleeping = true;
            const held = delayScope;
            delayScope = null;
            Queue.offerUnsafe(queue, {
              kind: "sleep",
              release: held === null ? Effect.void : Scope.close(held, Exit.void),
            });
            return;
          }

          sleeping = false;
          requestArm();
        },
      );

      requestArm();

      const session = yield* displaySession(bus);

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

/**
 * Follows logind's `BlockInhibited` on the bus from `connect`, which tests point at their private
 * bus: true while it lists `sleep`, then each change. False when there's no bus or logind can't
 * be read, so a caller waiting for false never hangs.
 */
export function watchSleepInhibited(
  connect: Effect.Effect<Gio.DBusConnection | null>,
): Stream.Stream<boolean> {
  return Stream.unwrap(
    Effect.map(connect, (bus) => {
      if (bus === null) {
        return Stream.succeed(false);
      }

      const readBlockInhibited = callDBus(
        bus,
        {
          busName: LOGIND_BUS_NAME,
          objectPath: LOGIND_MANAGER_PATH,
          interfaceName: PROPERTIES_INTERFACE,
          method: "Get",
          parameters: new GLib.Variant("(ss)", [LOGIND_MANAGER_INTERFACE, "BlockInhibited"]),
          replyType: "(v)",
          timeoutMs: LOGIND_TIMEOUT_MS,
        },
        (reply) => {
          const value = reply.getChildValue(0).getVariant();

          return (
            value.isOfType(new GLib.VariantType("s")) && hasSleepInhibitor(value.getString()[0])
          );
        },
      ).pipe(
        Effect.catch((error) =>
          Effect.logDebug("Reading logind's inhibitors failed", Cause.fail(error)).pipe(
            Effect.as(false),
          ),
        ),
      );

      return watchManager(bus).pipe(
        // Reads after the signal that ticked has finished, never inside it.
        Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readBlockInhibited))),
        Stream.changes,
      );
    }),
  );
}

/**
 * Ticks now, after every change to logind's Manager properties, and when logind starts or
 * stops. A burst of signals reads `BlockInhibited` once.
 */
function watchManager(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(LOGIND_BUS_NAME, LOGIND_MANAGER_PATH, LOGIND_MANAGER_INTERFACE),
          tick,
        );
        yield* subscribeDBusSignal(bus, nameOwnerChanged(LOGIND_BUS_NAME), tick);

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/** Whether a `BlockInhibited` value, a colon-separated list like `sleep:idle`, has `sleep`. */
function hasSleepInhibitor(blockInhibited: string): boolean {
  return blockInhibited.split(":").includes("sleep");
}
