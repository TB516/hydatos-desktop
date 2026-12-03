import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import packageJson from "../package.json" with { type: "json" };
import { makeShellCli } from "./cli/cli.ts";
import { ShellActions } from "./services/actions.ts";

// Identify the process in system monitors and `ps` instead of showing up as `node`.
process.title = "hydatos-shell";

// Layer-shell is already loaded, so strip only our preload entry before launching any apps,
// leaving any other preloads the user or environment set intact.
const remainingPreloads = (process.env.LD_PRELOAD ?? "")
  .split(/[:\s]+/u)
  .filter((entry) => entry.length > 0 && entry !== "libgtk4-layer-shell.so.0");

if (remainingPreloads.length === 0) {
  delete process.env.LD_PRELOAD;
} else {
  process.env.LD_PRELOAD = remainingPreloads.join(":");
}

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
  Command.run({ version: packageJson.version }),
  Effect.provide(Layer.mergeAll(NodeServices.layer, ShellActions.layer)),
  NodeRuntime.runMain,
);
