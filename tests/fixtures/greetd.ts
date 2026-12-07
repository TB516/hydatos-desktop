// A stand-in greetd on a private Unix socket, since the real one runs as root and starts sessions.
// It speaks greetd's real IPC framing and messages, and stands in for PAM with a password per
// user: each login asks for the password, then answers success or an `auth_error`.

import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { Effect, FileSystem, Schema } from "effect";
import type { Duration } from "effect";
import * as Socket from "effect/socket/Socket";
import {
  GreetdRequest,
  GreetdResponse,
  encodeFrame,
  makeFrameReader,
} from "../../src/services/greeter/greetd.ts";

const decodeRequest = Schema.decodeEffect(Schema.fromJsonString(GreetdRequest));
const encodeResponse = Schema.encodeEffect(Schema.fromJsonString(GreetdResponse));

/** The login a connection has in progress: who it's for, or null between logins. */
type Login = { username: string | null };

/**
 * Starts the stand-in greetd for the scope, in a temporary folder under `/tmp` (socket paths stop
 * at 108 bytes). `passwords` maps each user to their password, and `answerDelay` holds back every
 * answer, like a slow PAM module. Returns the socket's path and every request it has
 * had, in order.
 */
export const fakeGreetd = Effect.fn("fakeGreetd")(function* (options: {
  readonly passwords: ReadonlyMap<string, string>;
  readonly answerDelay?: Duration.Input | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "hydatos-greetd-" });
  const path = `${dir}/greetd.sock`;
  const requests: Array<GreetdRequest> = [];
  const server = yield* NodeSocketServer.make({ path });

  const answer = (request: GreetdRequest, login: Login): GreetdResponse => {
    switch (request.type) {
      case "create_session":
        login.username = request.username;
        return { type: "auth_message", auth_message_type: "secret", auth_message: "Password:" };
      case "post_auth_message_response":
        if (login.username !== null && options.passwords.get(login.username) === request.response) {
          return { type: "success" };
        }

        login.username = null;
        return { type: "error", error_type: "auth_error", description: "pam_authenticate failed" };
      case "start_session":
        return { type: "success" };
      case "cancel_session":
        login.username = null;
        return { type: "success" };
    }
  };

  yield* server
    .run((socket) =>
      Effect.gen(function* () {
        const pull = yield* Socket.readerBytes(socket);
        const writer = yield* socket.writer;
        const frame = makeFrameReader();
        const login: Login = { username: null };

        while (true) {
          for (const chunk of yield* pull) {
            for (const json of frame(chunk)) {
              const request = yield* decodeRequest(json);
              requests.push(request);

              yield* Effect.sleep(options.answerDelay ?? 0);
              yield* writer.write(encodeFrame(yield* encodeResponse(answer(request, login))));
            }
          }
        }
      }).pipe(Effect.scoped, Effect.ignore),
    )
    .pipe(Effect.forkScoped);

  return { path, requests };
});
