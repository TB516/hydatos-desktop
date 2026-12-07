import { Cause, Effect, Predicate } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { InstalledApps } from "../services/launcher/apps.ts";
import type { DesktopApp } from "../services/launcher/apps.ts";
import { Launcher } from "../services/launcher/launcher.ts";
import { AppUsage } from "../services/launcher/usage.ts";
import { Notifications } from "../services/notifications/notifications.ts";
import { shellRuntime } from "./runtime.ts";

export type { DesktopApp };
export { type AppMatch, searchApps } from "../services/launcher/search.ts";

/** Whether the launcher is open. */
export const launcherOpen = Atom.make(false).pipe(Atom.keepAlive);

// Counts the launcher's openings, so `launcherCatalog` reads the apps again on each one.
const launcherOpenings = Atom.make(0).pipe(Atom.keepAlive);

/** Opens the launcher, or closes it when it's open. */
export const toggleLauncher = Atom.writable<undefined, void>(
  () => undefined,
  (ctx) => {
    const open = !ctx.get(launcherOpen);

    if (open) {
      ctx.set(launcherOpenings, ctx.get(launcherOpenings) + 1);
    }

    ctx.set(launcherOpen, open);
  },
);

/** Closes the launcher. */
export const closeLauncher = Atom.writable<undefined, void>(
  () => undefined,
  (ctx) => ctx.set(launcherOpen, false),
);

/**
 * The installed apps and how much each was used lately, read again each time the launcher opens,
 * so apps installed or removed since show up without restarting the shell.
 */
export const launcherCatalog = shellRuntime.atom((get) =>
  Effect.gen(function* () {
    get(launcherOpenings);
    const apps = yield* InstalledApps.use((installed) => installed.list);
    const scores = yield* AppUsage.use((usage) => usage.scores);

    return { apps, scores };
  }),
);

/**
 * Closes the launcher, launches the app and counts a successful launch towards its frecency.
 * Failures are logged to the journal and shown as a desktop notification. Kept alive because the
 * launcher unmounts as it closes, and an unmounted run would be interrupted mid-launch.
 */
export const launchDesktopApp = shellRuntime
  .fn(
    Effect.fn("launchDesktopApp")(function* (app: DesktopApp, get: Atom.FnContext) {
      get.set(launcherOpen, false);

      const usage = yield* AppUsage;
      const launcher = yield* Launcher;
      const notifications = yield* Notifications;

      yield* launcher.launchApp(app.appId).pipe(
        Effect.andThen(usage.record(app.appId)),
        Effect.catchTag("LaunchFailed", (error) =>
          Effect.gen(function* () {
            yield* Effect.logError("App failed to launch", Cause.fail(error));
            yield* notifications.send({
              summary: `${app.name} failed to start`,
              body: error.message,
              iconName: "dialog-error-symbolic",
            });
          }),
        ),
        Effect.tapCauseIf(Predicate.not(Cause.hasInterruptsOnly), (cause) =>
          Effect.logError("App launch crashed", cause),
        ),
        Effect.annotateLogs({ appId: app.appId }),
      );
    }),
    { concurrent: true },
  )
  .pipe(Atom.keepAlive);
