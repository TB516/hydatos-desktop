import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { ShellActions } from "../../services/actions.ts";

/** Opens or closes the app launcher on the running shell (`hydatos-shell launcher toggle`). */
export const launcherCommand = Command.make(
  "launcher",
  { action: Argument.Literals("action", ["toggle"]) },
  Effect.fn("cli.launcher")(function* ({ action }) {
    const actions = yield* ShellActions;
    yield* actions.invoke(`launcher-${action}`);
  }),
).pipe(Command.withDescription("Open or close the app launcher"));
