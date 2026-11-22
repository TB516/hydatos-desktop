import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { Context, Effect, Layer, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** A command started but didn't finish cleanly. */
export class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", {
  /** Why it failed, such as "exit code 1". */
  message: Schema.String,
}) {}

/** Runs commands from the command menu. */
export class CommandRunner extends Context.Service<
  CommandRunner,
  {
    /** Runs `argv` and succeeds once it exits with code 0. */
    readonly run: (argv: ReadonlyArray<string>) => Effect.Effect<void, CommandFailed>;
  }
>()("hydatos-shell/CommandRunner") {
  static readonly layer = Layer.effect(
    CommandRunner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      return CommandRunner.of({
        run: (argv) =>
          Effect.gen(function* () {
            // Each command gets its own systemd scope, so it keeps running when the shell's
            // unit stops or restarts. systemd-run would otherwise expand `$` in the
            // arguments, rewriting a command such as `sh -c 'echo $HOME'`.
            const command = ChildProcess.make(
              "systemd-run",
              [
                "--user",
                "--scope",
                "--collect",
                "--quiet",
                "--expand-environment=no",
                "--",
                ...argv,
              ],
              // Effect owns a child's lifetime by default: it signals the child's process
              // group once it exits and kills it when the run is interrupted. A launched app
              // must outlive both, such as an editor whose launcher forks and exits, or the
              // bar unmounting when the last monitor goes away. Keeping the child in the
              // shell's process group and unreferencing it turns both off.
              { detached: false, stdin: "ignore", stdout: "inherit", stderr: "inherit" },
            );
            const handle = yield* spawner.spawn(command);
            yield* Effect.asVoid(handle.unref);
            const exitCode = yield* handle.exitCode;

            if (exitCode !== 0) {
              return yield* new CommandFailed({ message: `exit code ${exitCode}` });
            }
          }).pipe(
            Effect.scoped,
            // The cause says what went wrong, such as the signal that stopped the command.
            Effect.catchTag("PlatformError", (error) =>
              Effect.fail(
                new CommandFailed({
                  message: error.cause instanceof Error ? error.cause.message : error.message,
                }),
              ),
            ),
          ),
      });
    }),
  ).pipe(
    Layer.provide(NodeChildProcessSpawner.layer),
    Layer.provide([NodeFileSystem.layer, NodePath.layer]),
  );
}
