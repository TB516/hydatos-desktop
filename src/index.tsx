import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Deferred, Effect, Layer, Runtime } from "effect";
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

// Node has already picked up the wrapper's compile cache at startup, so clear it before launching
// any user apps while leaving any user-configured `NODE_COMPILE_CACHE` intact.
if (process.env.HYDATOS_OWNED_COMPILE_CACHE !== undefined) {
  delete process.env.NODE_COMPILE_CACHE;
  delete process.env.HYDATOS_OWNED_COMPILE_CACHE;
}

// Lazy-load GTKX and React only when starting the shell or greeter, so CLI subcommands like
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

// The login screen for greetd, with none of the shell's session UI or services. It ends once greetd
// has the session to start, which greetd only runs after the greeter exits.
const startGreeter = Effect.gen(function* () {
  const [{ createRoot, quit }, { Greeter }] = yield* Effect.promise(() =>
    Promise.all([import("@gtkx/react"), import("./ui/greeter/greeter.tsx")]),
  );
  const sessionStarted = yield* Deferred.make<void>();

  // GTKX passes the process's arguments on to GApplication, which would take `greeter` as a file
  // to open rather than starting up. The CLI has already read them.
  process.argv.splice(2);

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      createRoot().render(
        <Greeter onSessionStarted={() => Deferred.doneUnsafe(sessionStarted, Effect.void)} />,
      );
    }),
    () => Effect.sync(() => quit()),
  );

  yield* Deferred.await(sessionStarted);
}).pipe(Effect.scoped);

makeShellCli(startShell, startGreeter).pipe(
  Command.run({ version: packageJson.version }),
  Effect.provide(Layer.mergeAll(NodeServices.layer, ShellActions.layer)),
  // Ends the process along with the program, even with GLib sources or file watchers still open,
  // so greetd starts the session as soon as the greeter is done.
  NodeRuntime.runMain({
    teardown: (exit, onExit) =>
      Runtime.defaultTeardown(exit, (code) => {
        onExit(code);
        process.exit(code);
      }),
  }),
);
