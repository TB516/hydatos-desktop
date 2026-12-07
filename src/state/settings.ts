import { Cause, Effect, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Notifications } from "../services/notifications/notifications.ts";
import type { ModuleSettings, ShellSettings } from "../services/settings/resolve.ts";
import { Settings } from "../services/settings/settings.ts";
import { shellRuntime } from "./runtime.ts";

export type { ModuleSettings, ShellSettings };

/** The screen edge the bar sits on. */
export type BarEdge = ShellSettings["bar"]["edge"];

/**
 * The shell's settings from `settings.jsonc`, updated each time a save changes them. Kept alive,
 * so the file is followed for the whole session.
 */
export const shellSettings = shellRuntime
  .atom(Stream.unwrap(Settings.useSync((settings) => settings.changes)))
  .pipe(Atom.keepAlive);

/**
 * Whether the optional `module` runs. False until the settings first load, so a module turned off
 * in them never starts.
 */
export const moduleEnabled = Atom.family((module: keyof ModuleSettings) =>
  Atom.make((get) => {
    const settings = get(shellSettings);

    return AsyncResult.isSuccess(settings) && settings.value.modules[module];
  }),
);

/**
 * Logs each mistake in a settings file to the journal and shows it as a desktop notification,
 * through whichever notification daemon is running. The shell mounts it at startup.
 */
export const settingsErrorNotifier = shellRuntime.atom(
  Effect.gen(function* () {
    const settings = yield* Settings;
    const notifications = yield* Notifications;

    yield* settings.errors.pipe(
      Stream.runForEach((error) =>
        Effect.gen(function* () {
          yield* Effect.logError("Mistake in a settings file", Cause.fail(error)).pipe(
            Effect.annotateLogs({ path: error.path }),
          );
          yield* notifications.send({
            summary: "Settings not applied",
            body: `${error.path}\n${error.message}`,
            iconName: "dialog-error-symbolic",
          });
        }),
      ),
    );
  }),
);
