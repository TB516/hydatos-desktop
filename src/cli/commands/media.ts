import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { ShellActions } from "../../services/actions.ts";

/**
 * Plays, pauses or skips the playing or most recently played media player on the running shell
 * (`hydatos-shell media play-pause|next|previous`).
 */
export const mediaCommand = Command.make(
  "media",
  { action: Argument.Literals("action", ["play-pause", "next", "previous"]) },
  Effect.fn("cli.media")(function* ({ action }) {
    const actions = yield* ShellActions;
    yield* actions.invoke(`media-${action}`);
  }),
).pipe(Command.withDescription("Play, pause or skip the current media player's track"));
