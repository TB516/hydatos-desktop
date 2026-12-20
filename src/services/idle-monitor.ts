import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { Cause, Context, Duration, Effect, Layer, Schema, Stream } from "effect";
import * as Socket from "effect/socket/Socket";
import { encodeMessage, makeMessageFramer, readArgs } from "./wayland-wire.ts";
import type { WaylandArg, WaylandMessage } from "./wayland-wire.ts";

// Object ids are the client's to pick, so each connection uses the same fixed set.
const DISPLAY_ID = 1;
const REGISTRY_ID = 2;
const SYNC_CALLBACK_ID = 3;
const SEAT_ID = 4;
const IDLE_NOTIFIER_ID = 5;
const IDLE_NOTIFICATION_ID = 6;

// Opcodes from wayland.xml and ext-idle-notify-v1.xml.
const DISPLAY_SYNC = 0;
const DISPLAY_GET_REGISTRY = 1;
const DISPLAY_ERROR_EVENT = 0;
const REGISTRY_BIND = 0;
const REGISTRY_GLOBAL_EVENT = 0;
const IDLE_NOTIFIER_GET_IDLE_NOTIFICATION = 1;
const IDLE_NOTIFICATION_IDLED_EVENT = 0;

/** Whether the seat has gone idle, or come back after being idle. */
export type IdleEvent = "idled" | "resumed";

/** The compositor can't report idle time: no Wayland display, or no `ext-idle-notify-v1`. */
class IdleMonitorUnavailable extends Schema.TaggedError<
  IdleMonitorUnavailable,
  { readonly brand: unique symbol }
>()("IdleMonitorUnavailable", {
  message: Schema.String,
}) {}

/** Finds the compositor's socket the way libwayland does. */
function waylandSocketPath(): string | null {
  const display = process.env.WAYLAND_DISPLAY;
  const runtimeDir = process.env.XDG_RUNTIME_DIR;

  if (display === undefined || display.length === 0) {
    return null;
  }

  if (display.startsWith("/")) {
    return display;
  }

  if (runtimeDir === undefined || runtimeDir.length === 0) {
    return null;
  }

  return `${runtimeDir}/${display}`;
}

/**
 * Opens a Wayland connection for the current scope and returns a stream that asks for one idle
 * notification on the first seat, then emits its events. Closing the connection when the scope
 * closes destroys its objects on the compositor's side, and ends the stream without an error.
 */
const openIdleNotification = Effect.fnUntraced(function* (timeout: Duration.Duration) {
  const socketPath = waylandSocketPath();

  if (socketPath === null) {
    return yield* new IdleMonitorUnavailable({ message: "No Wayland display to connect to" });
  }

  const socket = yield* NodeSocket.makeNet({ path: socketPath, openTimeout: "2 seconds" });
  const pull = yield* Socket.readerBytes(socket);
  const writer = yield* socket.writer;

  // Added after the reader, so it runs before the reader's own finalizer, which fails a read still
  // waiting in another fiber with a close error, as when `Stream.switchMap` swaps the watch. Any
  // error from then on only means the watch is stopping.
  let closing = false;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closing = true;
    }),
  );

  const send = (objectId: number, opcode: number, args: ReadonlyArray<WaylandArg> = []) =>
    writer.write(encodeMessage(objectId, opcode, args));

  const frame = makeMessageFramer();
  const queued: Array<WaylandMessage> = [];

  // The next event from the compositor, failing on a protocol error, which also ends the
  // connection on the compositor's side.
  const nextMessage: Effect.Effect<WaylandMessage, Socket.SocketError | IdleMonitorUnavailable> =
    Effect.gen(function* () {
      let message = queued.shift();

      while (message === undefined) {
        for (const chunk of yield* pull) {
          const framed = frame(chunk);

          if (framed === null) {
            return yield* new IdleMonitorUnavailable({
              message: "Received a malformed Wayland message header",
            });
          }

          queued.push(...framed);
        }

        message = queued.shift();
      }

      if (message.objectId === DISPLAY_ID && message.opcode === DISPLAY_ERROR_EVENT) {
        const args = readArgs(message.args);
        const objectId = args.uint();
        const code = args.uint();

        return yield* new IdleMonitorUnavailable({
          message: `Wayland error ${code} on object ${objectId}: ${args.string()}`,
        });
      }

      return message;
    });

  // Asks for the idle notification.
  const subscribe = Effect.gen(function* () {
    // List the globals, then a sync round trip marks the end of the initial list.
    yield* send(DISPLAY_ID, DISPLAY_GET_REGISTRY, [REGISTRY_ID]);
    yield* send(DISPLAY_ID, DISPLAY_SYNC, [SYNC_CALLBACK_ID]);

    const globals = new Map<string, number>();

    while (true) {
      const message = yield* nextMessage;

      if (message.objectId === SYNC_CALLBACK_ID) {
        break;
      }

      if (message.objectId === REGISTRY_ID && message.opcode === REGISTRY_GLOBAL_EVENT) {
        const args = readArgs(message.args);
        const name = args.uint();
        const interfaceName = args.string();

        // The first seat stands in for the user, as in other idle daemons.
        if (!globals.has(interfaceName)) {
          globals.set(interfaceName, name);
        }
      }
    }

    const seatName = globals.get("wl_seat");
    const notifierName = globals.get("ext_idle_notifier_v1");

    if (seatName === undefined || notifierName === undefined) {
      return yield* new IdleMonitorUnavailable({
        message: "The compositor doesn't support ext-idle-notify-v1",
      });
    }

    // Version 1 has everything used here. Its `get_idle_notification`, unlike
    // `get_input_idle_notification`, waits while an app such as a video player inhibits idle.
    yield* send(REGISTRY_ID, REGISTRY_BIND, [seatName, "wl_seat", 1, SEAT_ID]);
    yield* send(REGISTRY_ID, REGISTRY_BIND, [
      notifierName,
      "ext_idle_notifier_v1",
      1,
      IDLE_NOTIFIER_ID,
    ]);
    yield* send(IDLE_NOTIFIER_ID, IDLE_NOTIFIER_GET_IDLE_NOTIFICATION, [
      IDLE_NOTIFICATION_ID,
      Duration.toMillis(timeout),
      SEAT_ID,
    ]);
  });

  const events = Stream.fromEffectRepeat(
    Effect.gen(function* () {
      while (true) {
        const message = yield* nextMessage;

        if (message.objectId === IDLE_NOTIFICATION_ID) {
          const event: IdleEvent =
            message.opcode === IDLE_NOTIFICATION_IDLED_EVENT ? "idled" : "resumed";
          return event;
        }
      }
    }),
  );

  return Stream.fromEffectDrain(subscribe).pipe(
    Stream.concat(events),
    Stream.catch((error) => (closing ? Stream.empty : Stream.fail(error))),
  );
});

/**
 * Tells the shell when the user goes idle, through the compositor's `ext-idle-notify-v1`. It
 * talks to the compositor over its own Wayland connection, since GTK doesn't expose the protocol.
 */
export class IdleMonitor extends Context.Service<
  IdleMonitor,
  {
    /**
     * Emits "idled" once the seat has had no input for `timeout`, and "resumed" at the next
     * input. Apps that inhibit idle, like a playing video, hold "idled" off. Logs a warning and
     * ends without events when the compositor can't report idle time.
     */
    readonly watch: (timeout: Duration.Duration) => Stream.Stream<IdleEvent>;
  }
>()("hydatos-desktop/services/idle-monitor/IdleMonitor") {
  static readonly layer = Layer.succeed(
    IdleMonitor,
    IdleMonitor.of({
      watch: (timeout) =>
        Stream.unwrap(openIdleNotification(timeout)).pipe(
          Stream.catch((error) =>
            Stream.fromEffectDrain(
              Effect.logWarning("Idle monitoring is unavailable", Cause.fail(error)),
            ),
          ),
        ),
    }),
  );
}
