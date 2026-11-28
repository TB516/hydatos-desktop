import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { expect, test } from "vitest";
import { ShellActions, type ShellActionName } from "../services/actions.ts";
import { makeShellCli } from "./cli.ts";

async function runCli(args: ReadonlyArray<string>) {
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

  await Effect.runPromise(
    run(args).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, actionsLayer))),
  );

  return { startedShell, invoked };
}

test("starts the shell when invoked with no subcommand", async () => {
  const result = await runCli([]);

  expect(result.startedShell).toBe(true);
  expect(result.invoked).toEqual([]);
});

test("routes subcommands to the running shell without starting a second instance", async () => {
  const result = await runCli(["lock"]);

  expect(result.startedShell).toBe(false);
  expect(result.invoked).toEqual(["lock"]);
});

test("routes brightness up and down to the running shell", async () => {
  const up = await runCli(["brightness", "up"]);
  const down = await runCli(["brightness", "down"]);

  expect(up.invoked).toEqual(["brightness-up"]);
  expect(down.invoked).toEqual(["brightness-down"]);
});

test("routes volume and microphone keys to the running shell", async () => {
  const up = await runCli(["volume", "up"]);
  const down = await runCli(["volume", "down"]);
  const mute = await runCli(["volume", "mute"]);
  const micMute = await runCli(["mic", "mute"]);

  expect([up.invoked, down.invoked, mute.invoked, micMute.invoked]).toEqual([
    ["volume-up"],
    ["volume-down"],
    ["volume-mute"],
    ["mic-mute"],
  ]);
});

test("rejects unknown subcommands", async () => {
  await expect(runCli(["does-not-exist"])).rejects.toThrow();
});
