import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber } from "effect";
import { fakeGreetd } from "../../../tests/fixtures/greetd.ts";
import { Greetd, encodeFrame, makeFrameReader } from "./greetd.ts";

it.live("logs in over greetd's socket, retrying after a wrong password", () =>
  Effect.gen(function* () {
    const server = yield* fakeGreetd({ passwords: new Map([["ada", "hunter2"]]) });

    const replies = yield* Effect.gen(function* () {
      const greetd = yield* Greetd;

      return [
        yield* greetd.request({ type: "create_session", username: "ada" }),
        yield* greetd.request({ type: "post_auth_message_response", response: "wrong" }),
        yield* greetd.request({ type: "create_session", username: "ada" }),
        yield* greetd.request({ type: "post_auth_message_response", response: "hunter2" }),
        yield* greetd.request({ type: "start_session", cmd: ["niri-session"], env: [] }),
      ];
    }).pipe(Effect.provide(Greetd.layerAt(server.path)));

    expect(replies.map((reply) => reply.type)).toEqual([
      "auth_message",
      "error",
      "auth_message",
      "success",
      "success",
    ]);
    expect(replies[0]).toEqual({
      type: "auth_message",
      auth_message_type: "secret",
      auth_message: "Password:",
    });
    expect(replies[1]).toMatchObject({ type: "error", error_type: "auth_error" });
    expect(server.requests.at(-1)).toEqual({
      type: "start_session",
      cmd: ["niri-session"],
      env: [],
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("starts a new connection after a request is interrupted before greetd answers", () =>
  Effect.gen(function* () {
    const server = yield* fakeGreetd({ passwords: new Map(), answerDelay: "200 millis" });

    const reply = yield* Effect.gen(function* () {
      const greetd = yield* Greetd;
      const slow = yield* greetd
        .request({ type: "create_session", username: "ada" })
        .pipe(Effect.forkChild({ startImmediately: true }));

      yield* Effect.sleep("50 millis");
      yield* Fiber.interrupt(slow);

      // The interrupted request's late prompt must not be read as this one's answer.
      return yield* greetd.request({ type: "cancel_session" });
    }).pipe(Effect.provide(Greetd.layerAt(server.path)));

    expect(reply).toEqual({ type: "success" });
    expect(server.requests).toEqual([
      { type: "create_session", username: "ada" },
      { type: "cancel_session" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("fails each request without GREETD_SOCK, and when greetd isn't listening", () =>
  Effect.gen(function* () {
    const request = Effect.gen(function* () {
      const greetd = yield* Greetd;
      return yield* greetd.request({ type: "cancel_session" });
    });

    const unset = yield* request.pipe(Effect.provide(Greetd.layerAt(undefined)), Effect.exit);
    const missing = yield* request.pipe(
      Effect.provide(Greetd.layerAt("/tmp/hydatos-no-greetd.sock")),
      Effect.exit,
    );

    expect(Exit.isFailure(unset) && Exit.findErrorOption(unset)).toMatchObject({
      _tag: "Some",
      value: { _tag: "GreetdUnavailable" },
    });
    expect(Exit.isFailure(missing) && Exit.findErrorOption(missing)).toMatchObject({
      _tag: "Some",
      value: { _tag: "GreetdIpcFailed" },
    });
  }),
);

it("reads messages split across reads and several in one read", () => {
  const read = makeFrameReader();
  const first = encodeFrame('{"type":"success"}');
  const second = encodeFrame('{"type":"cancel_session","note":"é"}');
  const both = new Uint8Array([...first, ...second]);

  expect(read(both.subarray(0, 3))).toEqual([]);
  expect(read(both.subarray(3, first.length + 5))).toEqual(['{"type":"success"}']);
  expect(read(both.subarray(first.length + 5))).toEqual(['{"type":"cancel_session","note":"é"}']);
});
