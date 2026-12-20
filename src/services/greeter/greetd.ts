// A client for greetd's IPC socket, which a greeter uses to log a user in: each message is a
// 4-byte length in the host's byte order, then that many bytes of JSON.
// https://man.sr.ht/~kennylevinsen/greetd/#ipc

import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { Context, Duration, Effect, Layer, RcRef, Schema, Semaphore } from "effect";
import * as Socket from "effect/socket/Socket";
import { endianness } from "node:os";

// greetd and its greeter always share a machine, so lengths use the host's byte order.
const littleEndian = endianness() === "LE";
const LENGTH_SIZE = 4;

/** A request a greeter sends greetd. */
export const GreetdRequest = Schema.Union([
  /** Starts logging `username` in, which answers with the first PAM prompt or a result. */
  Schema.Struct({ type: Schema.Literal("create_session"), username: Schema.String }),
  /** Answers the last `auth_message`: the typed text, or null for an `info` or `error` one. */
  Schema.Struct({
    type: Schema.Literal("post_auth_message_response"),
    response: Schema.NullOr(Schema.String),
  }),
  /** Starts the logged-in session's command once the greeter exits. */
  Schema.Struct({
    type: Schema.Literal("start_session"),
    cmd: Schema.Array(Schema.String),
    env: Schema.Array(Schema.String),
  }),
  /** Drops the login in progress. */
  Schema.Struct({ type: Schema.Literal("cancel_session") }),
]);

/** A request a greeter sends greetd. */
export type GreetdRequest = typeof GreetdRequest.Type;

/** greetd's answer to one request. */
export const GreetdResponse = Schema.Union([
  Schema.Struct({ type: Schema.Literal("success") }),
  /** `auth_error` is a wrong password or a refused login; `error` is anything else. */
  Schema.Struct({
    type: Schema.Literal("error"),
    error_type: Schema.Literals(["auth_error", "error"]),
    description: Schema.String,
  }),
  /** A PAM prompt: `visible` and `secret` want typed text back, `info` and `error` just show. */
  Schema.Struct({
    type: Schema.Literal("auth_message"),
    auth_message_type: Schema.Literals(["visible", "secret", "info", "error"]),
    auth_message: Schema.String,
  }),
]);

/** greetd's answer to one request. */
export type GreetdResponse = typeof GreetdResponse.Type;

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(GreetdRequest));
const decodeResponse = Schema.decodeEffect(Schema.fromJsonString(GreetdResponse));

/** There's no greetd to talk to: `GREETD_SOCK` isn't set, so this isn't running as its greeter. */
export class GreetdUnavailable extends Schema.TaggedError<
  GreetdUnavailable,
  { readonly brand: unique symbol }
>()("GreetdUnavailable", {
  message: Schema.String,
}) {}

/** greetd's socket couldn't be reached, hung up, or sent something that isn't its protocol. */
export class GreetdIpcFailed extends Schema.TaggedError<
  GreetdIpcFailed,
  { readonly brand: unique symbol }
>()("GreetdIpcFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Frames one JSON message: its UTF-8 length, then the bytes. */
export function encodeFrame(json: string): Uint8Array {
  const payload = new TextEncoder().encode(json);
  const bytes = new Uint8Array(LENGTH_SIZE + payload.length);
  new DataView(bytes.buffer).setUint32(0, payload.length, littleEndian);
  bytes.set(payload, LENGTH_SIZE);
  return bytes;
}

/**
 * Returns a function that takes each chunk read from the socket and returns the JSON messages it
 * completes. A read can end partway through a message or hold several, so leftover bytes wait for
 * the next chunk.
 */
export function makeFrameReader(): (chunk: Uint8Array) => ReadonlyArray<string> {
  const decoder = new TextDecoder();
  let buffered = new Uint8Array(0);

  return (chunk) => {
    const bytes = new Uint8Array(buffered.length + chunk.length);
    bytes.set(buffered);
    bytes.set(chunk, buffered.length);

    const view = new DataView(bytes.buffer);
    const messages: Array<string> = [];
    let offset = 0;

    while (bytes.length - offset >= LENGTH_SIZE) {
      const length = view.getUint32(offset, littleEndian);

      if (bytes.length - offset - LENGTH_SIZE < length) {
        break;
      }

      const start = offset + LENGTH_SIZE;
      messages.push(decoder.decode(bytes.subarray(start, start + length)));
      offset = start + length;
    }

    buffered = bytes.slice(offset);
    return messages;
  };
}

function ipcFailed(message: string) {
  return (cause: unknown) => new GreetdIpcFailed({ message, cause });
}

/**
 * Opens greetd's socket for the current scope and returns a way to send one request and read its
 * answer. Requests must go one at a time, which `Greetd` makes sure of.
 */
const openConnection = Effect.fnUntraced(function* (path: string) {
  const socket = yield* NodeSocket.makeNet({ path, openTimeout: "2 seconds" });
  const pull = yield* Socket.readerBytes(socket).pipe(
    Effect.mapError(ipcFailed("Can't connect to greetd")),
  );
  const writer = yield* socket.writer;
  const frame = makeFrameReader();
  const queued: Array<string> = [];

  const nextMessage = Effect.gen(function* () {
    let message = queued.shift();

    while (message === undefined) {
      for (const chunk of yield* pull) {
        queued.push(...frame(chunk));
      }

      message = queued.shift();
    }

    return message;
  });

  return Effect.fnUntraced(function* (request: GreetdRequest) {
    const json = yield* encodeRequest(request).pipe(
      Effect.mapError(ipcFailed("Can't encode a greetd request")),
    );
    yield* writer
      .write(encodeFrame(json))
      .pipe(Effect.mapError(ipcFailed("Can't write to greetd")));

    const reply = yield* nextMessage.pipe(Effect.mapError(ipcFailed("Can't read from greetd")));

    return yield* decodeResponse(reply).pipe(
      Effect.mapError(ipcFailed("greetd sent a message that isn't its protocol")),
    );
  });
});

/**
 * Talks to greetd as its greeter, over the socket in `GREETD_SOCK`. One connection carries the
 * whole login, since greetd drops a login in progress when its connection closes. It's opened on
 * the first request and opened again after a request fails or is interrupted.
 */
export class Greetd extends Context.Service<
  Greetd,
  {
    /**
     * Sends `request` and waits for greetd's answer. Requests run one at a time. Interrupting one
     * closes the connection, dropping any login in progress.
     */
    readonly request: (
      request: GreetdRequest,
    ) => Effect.Effect<GreetdResponse, GreetdUnavailable | GreetdIpcFailed>;
  }
>()("hydatos-desktop/services/greeter/greetd") {
  /** Talks to greetd at `socketPath`, or fails each request when it's undefined. */
  static layerAt(socketPath: string | undefined) {
    return Layer.effect(
      Greetd,
      Effect.gen(function* () {
        const oneAtATime = yield* Semaphore.make(1);
        const connection =
          socketPath === undefined || socketPath === ""
            ? null
            : yield* RcRef.make({
                acquire: openConnection(socketPath),
                // Kept between requests, since closing it would drop the login in progress.
                idleTimeToLive: Duration.infinity,
              });

        const request = Effect.fn("Greetd.request")(
          function* (request: GreetdRequest) {
            if (connection === null) {
              return yield* new GreetdUnavailable({
                message: "GREETD_SOCK isn't set, so greetd didn't start this greeter",
              });
            }

            const send = yield* RcRef.get(connection);

            // A connection that failed, or was interrupted before reading greetd's answer, is out
            // of step with greetd, so the next request starts a new one, which greetd sees as a
            // new greeter. Closing the old one drops the login it had in progress.
            return yield* send(request).pipe(
              Effect.tapError(() => RcRef.invalidate(connection)),
              Effect.onInterrupt(() => RcRef.invalidate(connection)),
            );
          },
          Effect.scoped,
          (effect) => oneAtATime.withPermit(effect),
        );

        return Greetd.of({ request });
      }),
    );
  }

  static readonly layer = Greetd.layerAt(process.env.GREETD_SOCK);
}
