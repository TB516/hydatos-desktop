import type { Effect } from "effect";
import { Command } from "effect/cli";
import { brightnessCommand } from "./commands/brightness.ts";
import { launcherCommand } from "./commands/launcher.ts";
import { lockCommand } from "./commands/lock.ts";
import { mediaCommand } from "./commands/media.ts";
import { micCommand } from "./commands/mic.ts";
import { volumeCommand } from "./commands/volume.ts";

/**
 * Root `hydatos-shell` CLI. Running with no subcommand starts the shell UI, and `greeter` starts the
 * login screen for greetd instead. The other subcommands forward actions to the already-running
 * shell instance over `org.gtk.Actions` D-Bus.
 */
export function makeShellCli(startShell: Effect.Effect<void>, startGreeter: Effect.Effect<void>) {
  return Command.make("hydatos-shell", {}, () => startShell).pipe(
    Command.withDescription("Hydatos desktop shell"),
    Command.withSubcommands([
      Command.make("greeter", {}, () => startGreeter).pipe(
        Command.withDescription("Run the login screen, as greetd's greeter"),
      ),
      lockCommand,
      launcherCommand,
      brightnessCommand,
      volumeCommand,
      micCommand,
      mediaCommand,
    ]),
  );
}
