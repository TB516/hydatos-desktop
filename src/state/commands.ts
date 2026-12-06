import { Cause, Effect, Equal, Predicate } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { appIcon, Launcher } from "../services/launcher/launcher.ts";
import type { MenuEntry } from "../services/launcher/launcher.ts";
import { Notifications } from "../services/notifications/notifications.ts";
import { shellRuntime } from "./runtime.ts";
import { shellSettings } from "./settings.ts";

export type { MenuEntry };

// Only the command menu's part of the settings, so other changes don't read the defaults again.
const commandSettings = Atom.make((get) =>
  AsyncResult.map(get(shellSettings), (settings) => settings.commands),
).pipe(Atom.withEquality(Equal.equals));

/**
 * The entries shown in the command menu, in display order: the settings' `commands`, with an
 * app's own icon where its entry sets none, or the system's default Terminal and Files when no
 * settings file sets them.
 */
export const menuEntries = shellRuntime.atom((get) =>
  Effect.gen(function* () {
    const commands = yield* get.result(commandSettings);

    if (commands !== undefined) {
      return commands.map(withAppIcon);
    }

    return yield* Launcher.use((launcher) => launcher.defaultMenuEntries);
  }),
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

function withAppIcon(entry: MenuEntry): MenuEntry {
  if (entry.kind !== "app" || entry.iconName !== null) {
    return entry;
  }

  return { ...entry, iconName: appIcon(entry.appId) };
}

function runEntry(launcher: Launcher["Service"], entry: MenuEntry) {
  if (entry.kind === "app") {
    return launcher.launchApp(entry.appId);
  }

  return launcher.runCommand(entry.argv);
}
