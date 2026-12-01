import { Cause, Effect, Predicate } from "effect";
import { Launcher, type MenuEntry } from "../services/launcher/launcher.ts";
import { Notifications } from "../services/notifications/notifications.ts";
import { shellRuntime } from "./runtime.ts";

export type { MenuEntry };

/**
 * The entries shown in the command menu, in display order. Falls back to the system's default
 * Terminal and Files until the settings file exists.
 */
export const menuEntries = shellRuntime.atom(
  Launcher.use((launcher) => launcher.defaultMenuEntries),
);

/**
 * Launches a command menu entry (app or command). Failures are logged to the journal and shown
 * as a desktop notification rather than inside the menu. Runs can overlap.
 */
export const launchMenuEntry = shellRuntime.fn(
  Effect.fn("launchMenuEntry")(function* (entry: MenuEntry) {
    const launcher = yield* Launcher;
    const notifications = yield* Notifications;

    const run = runEntry(launcher, entry);

    yield* run.pipe(
      Effect.catchTag("LaunchFailed", (error) =>
        Effect.gen(function* () {
          yield* Effect.logError("Command menu entry failed", Cause.fail(error));
          yield* notifications.send({
            summary: `${entry.label} failed`,
            body: error.message,
            iconName: "dialog-error-symbolic",
          });
        }),
      ),
      Effect.tapCauseIf(Predicate.not(Cause.hasInterruptsOnly), (cause) =>
        Effect.logError("Command menu entry crashed", cause),
      ),
      Effect.annotateLogs({ entryId: entry.id, kind: entry.kind }),
    );
  }),
  { concurrent: true },
);

function runEntry(launcher: Launcher["Service"], entry: MenuEntry) {
  if (entry.kind === "app") {
    return launcher.launchApp(entry.appId);
  }

  return launcher.runCommand(entry.argv);
}
