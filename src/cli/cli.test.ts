import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { ShellActions } from "../services/actions.ts";
import type { ShellActionName } from "../services/actions.ts";
import { makeShellCli } from "./cli.ts";

function runCli(args: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    let startedShell = false;
    let startedGreeter = false;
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
      Effect.sync(() => {
        startedGreeter = true;
      }),
    );

    const run = Command.runWith(cli, { version: "0.0.0", renderErrors: false });

    yield* run(args).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, actionsLayer)));

    return { startedShell, startedGreeter, invoked };
  });
}

it.effect("starts the shell when invoked with no subcommand", () =>
  Effect.gen(function* () {
    const result = yield* runCli([]);

    expect(result.startedShell).toBe(true);
    expect(result.startedGreeter).toBe(false);
    expect(result.invoked).toEqual([]);
  }),
);

it.effect("starts only the greeter for `greeter`", () =>
  Effect.gen(function* () {
    const result = yield* runCli(["greeter"]);

    expect(result.startedGreeter).toBe(true);
    expect(result.startedShell).toBe(false);
    expect(result.invoked).toEqual([]);
  }),
);

// The command line a compositor keybind runs for each action. A new action fails to
// typecheck here until it has one.
const commandLines = {
  lock: ["lock"],
  "launcher-toggle": ["launcher", "toggle"],
  "brightness-up": ["brightness", "up"],
  "brightness-down": ["brightness", "down"],
  "volume-up": ["volume", "up"],
  "volume-down": ["volume", "down"],
  "volume-mute": ["volume", "mute"],
  "mic-mute": ["mic", "mute"],
  "media-play-pause": ["media", "play-pause"],
  "media-next": ["media", "next"],
  "media-previous": ["media", "previous"],
} satisfies Record<ShellActionName, ReadonlyArray<string>>;

it.effect("routes each action's command line to the running shell, never starting a second", () =>
  Effect.gen(function* () {
    for (const [action, args] of Object.entries(commandLines)) {
      const result = yield* runCli(args);

      expect(result, args.join(" ")).toEqual({
        startedShell: false,
        startedGreeter: false,
        invoked: [action],
      });
    }
  }),
);

it.effect("rejects unknown subcommands and arguments", () =>
  Effect.gen(function* () {
    const error = yield* runCli(["does-not-exist"]).pipe(Effect.flip);

    expect(error).toMatchObject({
      _tag: "ShowHelp",
      errors: [expect.objectContaining({ _tag: "UnknownSubcommand" })],
    });
    expect(yield* runCli(["media", "stop"]).pipe(Effect.flip)).toMatchObject({ _tag: "ShowHelp" });
  }),
);
