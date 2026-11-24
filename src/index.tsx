import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { makeShellCli } from "./cli/cli.ts";
import { ShellActions } from "./services/actions.ts";

// Layer-shell is already loaded, so keep the preload out of the apps the shell launches.
delete process.env.LD_PRELOAD;

// Lazy-load GTKX and React only when starting the shell, so CLI subcommands like
// `hydatos-shell lock` send their D-Bus call and exit without loading GTK.
const startShell = Effect.gen(function* () {
  const [{ createRoot, quit }, { Shell }] = yield* Effect.promise(() =>
    Promise.all([import("@gtkx/react"), import("./ui/shell.tsx")]),
  );

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      createRoot().render(<Shell />);
    }),
    () => Effect.sync(() => quit()),
  );

  return yield* Effect.never;
}).pipe(Effect.scoped);

makeShellCli(startShell).pipe(
  Command.run({ version: "0.0.0" }),
  Effect.provide(Layer.mergeAll(NodeServices.layer, ShellActions.layer)),
  NodeRuntime.runMain,
);
