import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { ShellActions } from "../../services/actions.ts";

/** Steps the screen backlight on the running shell (`hydatos-shell brightness up|down`). */
export const brightnessCommand = Command.make(
  "brightness",
  { direction: Argument.Literals("direction", ["up", "down"]) },
  Effect.fn("cli.brightness")(function* ({ direction }) {
    const actions = yield* ShellActions;
    yield* actions.invoke(`brightness-${direction}`);
  }),
).pipe(Command.withDescription("Turn the screen brightness up or down"));
