import { Cause, Effect, Predicate } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { CommandRunner } from "../services/command-runner.ts";
import { shellRuntime } from "./runtime.ts";

/** A command menu entry. */
export type Command = {
  readonly label: string;
  /** A symbolic icon from the icon theme. */
  readonly iconName: string;
  readonly argv: ReadonlyArray<string>;
};

/** The command menu, in display order. Hard-coded until the settings app exists. */
export const commands = new Map<string, Command>([
  ["terminal", { label: "Terminal", iconName: "utilities-terminal-symbolic", argv: ["ghostty"] }],
  ["files", { label: "Files", iconName: "folder-symbolic", argv: ["nautilus", "--new-window"] }],
  [
    "settings",
    { label: "Settings", iconName: "emblem-system-symbolic", argv: ["gnome-control-center"] },
  ],
  [
    "system-monitor",
    {
      label: "System Monitor",
      iconName: "utilities-system-monitor-symbolic",
      argv: ["flatpak", "run", "io.missioncenter.MissionCenter"],
    },
  ],
]);

/**
 * Runs a command menu entry. While it runs the result is waiting, then it holds the
 * outcome of the latest run. Runs can overlap, such as two terminals.
 */
export const runCommand = Atom.family((commandId: string) =>
  shellRuntime.fn(
    Effect.fn("runCommand")(
      function* () {
        const command = commands.get(commandId);

        if (command === undefined) {
          return yield* Effect.die(`Unknown command ${commandId}`);
        }

        const runner = yield* CommandRunner;
        yield* runner.run(command.argv);
      },
      Effect.tapCauseIf(Predicate.not(Cause.hasInterruptsOnly), (cause) =>
        Effect.logError("Command failed", cause),
      ),
      Effect.annotateLogs({ commandId }),
    ),
    { concurrent: true },
  ),
);
