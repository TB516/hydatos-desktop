import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { ShellActions, type ShellActionName } from "../services/actions.ts";
import { makeShellCli } from "./cli.ts";

function runCli(args: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    let startedShell = false;
    const invoked: Array<ShellActionName> = [];

    const actionsLayer = Layer.succeed(
      ShellActions,
      ShellActions.of({
        invoke: (name) =>
          Effect.sync(() => {
            invoked.push(name);
          }),
      }),
    );

    const cli = makeShellCli(
      Effect.sync(() => {
        startedShell = true;
      }),
    );

    const run = Command.runWith(cli, { version: "0.0.0", renderErrors: false });

    yield* run(args).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, actionsLayer)));

    return { startedShell, invoked };
  });
}

it.effect("starts the shell when invoked with no subcommand", () =>
  Effect.gen(function* () {
    const result = yield* runCli([]);

    expect(result.startedShell).toBe(true);
    expect(result.invoked).toEqual([]);
  }),
);

it.effect("routes subcommands to the running shell without starting a second instance", () =>
  Effect.gen(function* () {
    const result = yield* runCli(["lock"]);

    expect(result.startedShell).toBe(false);
    expect(result.invoked).toEqual(["lock"]);
  }),
);

it.effect("routes launcher toggle to the running shell", () =>
  Effect.gen(function* () {
    const result = yield* runCli(["launcher", "toggle"]);

    expect(result.startedShell).toBe(false);
    expect(result.invoked).toEqual(["launcher-toggle"]);
  }),
);

it.effect("routes brightness up and down to the running shell", () =>
  Effect.gen(function* () {
    const up = yield* runCli(["brightness", "up"]);
    const down = yield* runCli(["brightness", "down"]);

    expect(up.invoked).toEqual(["brightness-up"]);
    expect(down.invoked).toEqual(["brightness-down"]);
  }),
);

it.effect("routes volume and microphone keys to the running shell", () =>
  Effect.gen(function* () {
    const up = yield* runCli(["volume", "up"]);
    const down = yield* runCli(["volume", "down"]);
    const mute = yield* runCli(["volume", "mute"]);
    const micMute = yield* runCli(["mic", "mute"]);

    expect([up.invoked, down.invoked, mute.invoked, micMute.invoked]).toEqual([
      ["volume-up"],
      ["volume-down"],
      ["volume-mute"],
      ["mic-mute"],
    ]);
  }),
);

it.effect("routes media keys to the running shell", () =>
  Effect.gen(function* () {
    const playPause = yield* runCli(["media", "play-pause"]);
    const next = yield* runCli(["media", "next"]);
    const previous = yield* runCli(["media", "previous"]);
    const unknown = yield* runCli(["media", "stop"]).pipe(Effect.flip);

    expect([playPause.invoked, next.invoked, previous.invoked]).toEqual([
      ["media-play-pause"],
      ["media-next"],
      ["media-previous"],
    ]);
    expect(unknown).toMatchObject({ _tag: "ShowHelp" });
  }),
);

it.effect("rejects unknown subcommands", () =>
  Effect.gen(function* () {
    const error = yield* runCli(["does-not-exist"]).pipe(Effect.flip);

    expect(error).toMatchObject({
      _tag: "ShowHelp",
      errors: [expect.objectContaining({ _tag: "UnknownSubcommand" })],
    });
  }),
);
