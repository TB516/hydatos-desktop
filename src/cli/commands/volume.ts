import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { ShellActions } from "../../services/actions.ts";

/** Steps or mutes the speaker on the running shell (`hydatos-shell volume up|down|mute`). */
export const volumeCommand = Command.make(
  "volume",
  { action: Argument.Literals("action", ["up", "down", "mute"]) },
  Effect.fn("cli.volume")(function* ({ action }) {
    const actions = yield* ShellActions;
    yield* actions.invoke(`volume-${action}`);
  }),
).pipe(Command.withDescription("Turn the volume up or down, or mute and unmute the speaker"));
