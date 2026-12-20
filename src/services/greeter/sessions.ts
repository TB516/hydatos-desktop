import * as GLib from "@gtkx/gi/glib";
import { Cause, Context, Effect, FileSystem, Layer, Path, Schema } from "effect";

const DESKTOP_ENTRY_GROUP = "Desktop Entry";

/** Where Wayland compositors install their login sessions. */
const WAYLAND_SESSIONS_DIR = "/usr/share/wayland-sessions";

/** A desktop session the greeter can start, from its `wayland-sessions` entry. */
export type WaylandSession = {
  /** The entry's file name without `.desktop`, like `niri`. */
  readonly id: string;
  readonly name: string;
  /**
   * The command line to start it, split into its arguments. It runs under `systemd-cat` when
   * that's installed, so what the session's wrapper prints goes to the journal rather than the
   * console behind the login screen.
   */
  readonly command: ReadonlyArray<string>;
  /** The desktop names for `XDG_CURRENT_DESKTOP`, from `DesktopNames`. */
  readonly desktopNames: ReadonlyArray<string>;
};

/** A session's desktop entry couldn't be read, or isn't a valid one. */
class SessionEntryUnreadable extends Schema.TaggedError<
  SessionEntryUnreadable,
  { readonly brand: unique symbol }
>()("SessionEntryUnreadable", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * Expands the desktop entry field codes (`%f`, `%U`, `%i` and the rest) in one `Exec` argument
 * for a session started with no files: an argument that's only a field code is dropped, other
 * codes become nothing, and `%%` becomes `%`. Returns null for a dropped argument.
 */
function expandFieldCodes(argument: string): string | null {
  if (/^%[A-Za-z]$/u.test(argument)) {
    return null;
  }

  return argument.replaceAll(/%([%A-Za-z])/gu, (_match, code: string) => (code === "%" ? "%" : ""));
}

/**
 * Whether `tryExec`, a desktop entry's `TryExec`, is installed: an executable file at an absolute
 * path, or a program by that name on `PATH`.
 */
function isInstalled(tryExec: string): boolean {
  if (!tryExec.includes("/")) {
    return GLib.findProgramInPath(tryExec) !== null;
  }

  return (
    GLib.fileTest(tryExec, GLib.FileTest.IS_REGULAR) &&
    GLib.fileTest(tryExec, GLib.FileTest.IS_EXECUTABLE)
  );
}

/**
 * The session in the desktop entry at `path`, or null when it's hidden from session pickers
 * (`Hidden` or `NoDisplay`), its `TryExec` program isn't installed, or it has no command.
 */
function readSessionEntry(path: string, id: string, systemdCat: string | null) {
  return Effect.try({
    try: (): WaylandSession | null => {
      const entry = new GLib.KeyFile();
      entry.loadFromFile(path, GLib.KeyFileFlags.NONE);

      const [keys] = entry.getKeys(DESKTOP_ENTRY_GROUP);
      const has = (key: string) => keys.includes(key);
      const flag = (key: string) => has(key) && entry.getBoolean(DESKTOP_ENTRY_GROUP, key);

      if (flag("Hidden") || flag("NoDisplay") || !has("Name") || !has("Exec")) {
        return null;
      }

      if (has("TryExec") && !isInstalled(entry.getString(DESKTOP_ENTRY_GROUP, "TryExec"))) {
        return null;
      }

      const exec = entry.getString(DESKTOP_ENTRY_GROUP, "Exec");

      if (exec.trim() === "") {
        return null;
      }

      // Desktop entries quote `Exec` arguments much like a shell does, so split it first and
      // expand field codes per argument, keeping quoted spaces and `--flag=%f` intact.
      const [, argv] = GLib.shellParseArgv(exec);
      const command = argv.map(expandFieldCodes).filter((argument) => argument !== null);

      if (command.length === 0) {
        return null;
      }

      return {
        id,
        name: entry.getLocaleString(DESKTOP_ENTRY_GROUP, "Name", null),
        command:
          systemdCat === null
            ? command
            : [systemdCat, `--identifier=${id}`, "--stderr-priority=warning", "--", ...command],
        desktopNames: has("DesktopNames")
          ? entry.getStringList(DESKTOP_ENTRY_GROUP, "DesktopNames")
          : [],
      };
    },
    catch: (cause) => new SessionEntryUnreadable({ path, cause }),
  });
}

/** The Wayland desktop sessions installed on the system, for the greeter's session picker. */
export class WaylandSessions extends Context.Service<
  WaylandSessions,
  {
    /** Every session sorted by name, or empty when none is installed or readable. */
    readonly list: Effect.Effect<ReadonlyArray<WaylandSession>>;
  }
>()("hydatos-desktop/services/greeter/sessions/WaylandSessions") {
  /**
   * Reads the sessions in `directory`, which tests point at a temporary folder. Sessions run
   * under `systemdCat`, by default `systemd-cat` from `PATH`, or as they are when it's null.
   */
  static layerAt(directory: string, systemdCat?: string | null) {
    return Layer.effect(
      WaylandSessions,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const logger =
          systemdCat === undefined ? GLib.findProgramInPath("systemd-cat") : systemdCat;

        const list = Effect.gen(function* () {
          const files = yield* fs
            .readDirectory(directory)
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("Can't list the installed sessions", Cause.fail(error)).pipe(
                  Effect.as([]),
                ),
              ),
            );

          const sessions = yield* Effect.forEach(
            files.filter((file) => file.endsWith(".desktop")),
            (file) =>
              readSessionEntry(
                path.join(directory, file),
                file.slice(0, -".desktop".length),
                logger,
              ).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Skipping an unreadable session", Cause.fail(error)).pipe(
                    Effect.annotateLogs({ path: error.path }),
                    Effect.as(null),
                  ),
                ),
              ),
            { concurrency: 1 },
          );

          return sessions
            .filter((session) => session !== null)
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        }).pipe(Effect.annotateLogs({ directory }), Effect.withSpan("WaylandSessions.list"));

        return WaylandSessions.of({ list });
      }),
    );
  }

  static readonly layer = WaylandSessions.layerAt(WAYLAND_SESSIONS_DIR);
}
