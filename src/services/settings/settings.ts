import * as GLib from "@gtkx/gi/glib";
import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  RcRef,
  Result,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { applySettingsText, defaultSettings, resolveSettings } from "./resolve.ts";
import type { ShellSettings } from "./resolve.ts";
import { defaultDocument } from "./schema.ts";
import type { SettingsDocument } from "./schema.ts";

/** How long a save has to settle, so an editor's several steps for one save reload once. */
const SAVE_SETTLE_TIME = Duration.millis(50);

/** How long to wait before watching again after a watch fails, like on an unreadable folder. */
const WATCH_RETRY_TIME = Duration.seconds(10);

const SETTINGS_FILE = ["hydatos-shell", "settings.jsonc"];

/** The user's settings, `~/.config/hydatos-shell/settings.jsonc` unless XDG says otherwise. */
export const userSettingsPath = GLib.buildFilenamev([GLib.getUserConfigDir(), ...SETTINGS_FILE]);

/** Where the OS's defaults may be, like `/etc/xdg/hydatos-shell/settings.jsonc`, first first. */
export const systemSettingsPaths = GLib.getSystemConfigDirs().map((directory) =>
  GLib.buildFilenamev([directory, ...SETTINGS_FILE]),
);

/** A settings file that couldn't be read, or has a mistake in it. */
export class SettingsError extends Schema.TaggedError<
  SettingsError,
  { readonly brand: unique symbol }
>()("SettingsError", {
  /** The file with the mistake. */
  path: Schema.String,
  /** What's wrong, with the line and column or the field it's in. */
  message: Schema.String,
}) {}

type Status = {
  readonly settings: ShellSettings;
  /** The mistakes found by the load that set `settings`. */
  readonly errors: ReadonlyArray<SettingsError>;
};

/**
 * The shell's settings: the built-in defaults, under the OS's file, under the user's file, which
 * is followed as it changes. The OS's file is read once, at the start. A missing file counts as
 * empty. A broken one is reported on `errors` and skipped: a broken OS file at the start leaves
 * the built-in defaults, and a broken user file keeps the last settings that worked.
 *
 * Files are read while something follows `changes` or `errors`, shared by every follower, so
 * building the service never waits on the disk.
 */
export class Settings extends Context.Service<
  Settings,
  {
    /** The current settings, then the new settings after every change that alters them. */
    readonly changes: Stream.Stream<ShellSettings>;
    /**
     * Each mistake found in a settings file, once per broken version of the file. A follower
     * that starts while the current settings came with mistakes gets those first.
     */
    readonly errors: Stream.Stream<SettingsError>;
  }
>()("hydatos-desktop/services/settings/settings") {
  /**
   * Reads the user's settings from `userPath` and the OS's from the first of `systemPaths` that
   * exists, which tests point at a temporary folder.
   */
  static layerAt(paths: {
    readonly userPath: string;
    readonly systemPaths: ReadonlyArray<string>;
  }) {
    return Layer.effect(
      Settings,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const status = yield* SubscriptionRef.make<Status>({
          settings: defaultSettings,
          errors: [],
        });

        /** The file's text, or null when there's no file. */
        const readText = (file: string) =>
          fs.readFileString(file).pipe(
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              () => Effect.succeed(null),
            ),
            Effect.mapError(
              (error) =>
                new SettingsError({ path: file, message: `Can't read it: ${error.message}` }),
            ),
          );

        /** The built-in defaults under the OS's file, or with the mistakes that skipped it. */
        const loadSystem = Effect.gen(function* () {
          for (const file of paths.systemPaths) {
            const text = yield* readText(file).pipe(Effect.result);

            if (Result.isFailure(text)) {
              return { document: defaultDocument, errors: [text.failure] };
            }

            if (text.success === null) {
              continue;
            }

            const document = applySettingsText(defaultDocument, text.success);

            if (Result.isFailure(document)) {
              return {
                document: defaultDocument,
                errors: [new SettingsError({ path: file, message: document.failure })],
              };
            }

            return { document: document.success, errors: [] };
          }

          return { document: defaultDocument, errors: [] };
        });

        /** The settings from the user's file over `base`, or the mistakes in it. */
        const loadUser = (base: SettingsDocument, text: string | null) => {
          if (text === null) {
            return Result.succeed(resolveSettings(base));
          }

          return Result.map(applySettingsText(base, text), resolveSettings).pipe(
            Result.mapError((message) => new SettingsError({ path: paths.userPath, message })),
          );
        };

        const watcher = yield* RcRef.make({
          acquire: Effect.gen(function* () {
            const system = yield* loadSystem;
            const first = yield* readText(paths.userPath).pipe(Effect.result);
            // The text of the last load, so a change event that left the file as it was, like
            // the one each new watch starts with, doesn't load it again.
            let loadedText = Result.isSuccess(first) ? first.success : undefined;
            const user = Result.flatMap(first, (text) => loadUser(system.document, text));

            yield* SubscriptionRef.set(status, {
              settings: Result.getOrElse(user, () => resolveSettings(system.document)),
              errors: Result.isFailure(user) ? [...system.errors, user.failure] : system.errors,
            });

            const reload = Effect.gen(function* () {
              const text = yield* readText(paths.userPath).pipe(Effect.result);

              if (Result.isFailure(text)) {
                loadedText = undefined;
                yield* SubscriptionRef.update(status, (current) => ({
                  settings: current.settings,
                  errors: [text.failure],
                }));
                return;
              }

              if (text.success === loadedText) {
                return;
              }

              loadedText = text.success;
              const user = loadUser(system.document, text.success);

              yield* SubscriptionRef.update(status, (current) =>
                Result.match(user, {
                  onSuccess: (settings) => ({ settings, errors: [] }),
                  onFailure: (error) => ({ settings: current.settings, errors: [error] }),
                }),
              );
            });

            yield* fileChanges(fs, path, paths.userPath).pipe(
              Stream.debounce(SAVE_SETTLE_TIME),
              Stream.runForEach(() => reload),
              Effect.forkScoped,
            );
          }),
        });

        const followStatus = Stream.unwrap(
          RcRef.get(watcher).pipe(Effect.as(SubscriptionRef.changes(status))),
        );

        return Settings.of({
          changes: followStatus.pipe(
            Stream.map((current) => current.settings),
            Stream.changes,
          ),
          errors: followStatus.pipe(
            Stream.flatMap((current) => Stream.fromIterable(current.errors)),
          ),
        });
      }),
    );
  }

  /** Reads `~/.config/hydatos-shell/settings.jsonc` over the OS's defaults in XDG's folders. */
  static readonly layer = Settings.layerAt({
    userPath: userSettingsPath,
    systemPaths: systemSettingsPaths,
  });
}

/**
 * Ticks whenever `file` may have changed, until interrupted. Watches its folder rather than the
 * file, so a save that writes elsewhere and renames over it still counts. While the folder is
 * missing, it watches the nearest folder above that exists, and starts over once the next folder
 * down appears, or after the watched folder is deleted. Each new watch ticks once it's in place,
 * since the file may have changed while nothing watched it.
 */
function fileChanges(
  fs: FileSystem.FileSystem,
  path: Path.Path,
  file: string,
): Stream.Stream<void> {
  const directory = path.dirname(file);
  const name = path.basename(file);

  const watchOnce = Stream.unwrap(
    Effect.gen(function* () {
      if (yield* fs.exists(directory)) {
        return watchFrom(fs, directory).pipe(
          Stream.takeUntilEffect((event) =>
            event?.path === path.basename(directory)
              ? Effect.map(fs.exists(directory), (exists) => !exists)
              : Effect.succeed(false),
          ),
          Stream.filter((event) => event === null || event.path === name),
          Stream.as(undefined),
        );
      }

      let ancestor = path.dirname(directory);

      while (!(yield* fs.exists(ancestor))) {
        ancestor = path.dirname(ancestor);
      }

      const next = path.relative(ancestor, directory).split(path.sep)[0] ?? "";
      const nextAppeared = watchFrom(fs, ancestor).pipe(
        Stream.filterEffect((event) =>
          event === null || event.path === next
            ? fs.exists(path.join(ancestor, next))
            : Effect.succeed(false),
        ),
        Stream.take(1),
        Stream.drain,
      );

      // Ticks first, as the file went with its folder if the folder was just moved away.
      return Stream.concat(Stream.succeed(undefined), nextAppeared);
    }),
  );

  return watchOnce.pipe(
    Stream.catchTag("PlatformError", (error) =>
      Stream.fromEffectDrain(
        Effect.logWarning(
          "Can't watch the settings file, trying again soon",
          Cause.fail(error),
        ).pipe(Effect.andThen(Effect.sleep(WATCH_RETRY_TIME))),
      ),
    ),
    Stream.forever,
  );
}

/** `directory`'s changes, starting with null once the watch is in place. */
function watchFrom(fs: FileSystem.FileSystem, directory: string) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();

      return Stream.merge(
        fs.watch(directory, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) }),
        Stream.fromEffect(Deferred.await(ready)).pipe(Stream.as(null)),
      );
    }),
  );
}
