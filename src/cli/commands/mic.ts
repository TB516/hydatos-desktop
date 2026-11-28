import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { ShellActions } from "../../services/actions.ts";

/** Mutes or unmutes the microphone on the running shell (`hydatos-shell mic mute`). */
export const micCommand = Command.make(
  "mic",
  { action: Argument.Literals("action", ["mute"]) },
  Effect.fn("cli.mic")(function* () {
    const actions = yield* ShellActions;
    yield* actions.invoke("mic-mute");
  }),
).pipe(Command.withDescription("Mute or unmute the microphone"));
