import { Effect } from "effect";
import { Command } from "effect/cli";
import { ShellActions } from "../../services/actions.ts";

/** Locks the running desktop session (`hydatos-shell lock`). */
export const lockCommand = Command.make(
  "lock",
  {},
  Effect.fn("cli.lock")(function* () {
    const actions = yield* ShellActions;
    yield* actions.invoke("lock");
  }),
).pipe(Command.withDescription("Lock the screen"));
