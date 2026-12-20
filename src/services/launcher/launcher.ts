import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GioUnix from "@gtkx/gi/giounix";
import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, Layer, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect FileSystem does not expose raw POSIX file descriptors for launchUrisAsManagerWithFds.
import { closeSync, openSync } from "node:fs";
import { callDBus, getSessionBus } from "../dbus/client.ts";

const SYSTEMD_BUS_NAME = "org.freedesktop.systemd1";
const SYSTEMD_OBJECT_PATH = "/org/freedesktop/systemd1";
const SYSTEMD_MANAGER_INTERFACE = "org.freedesktop.systemd1.Manager";

/** An entry in the command menu: either an installed app by ID or a command line. */
export type MenuEntry =
  | {
      readonly kind: "app";
      readonly id: string;
      readonly label: string;
      /** An icon name from the icon theme or an image's absolute path, or null for none. */
      readonly iconName: string | null;
      readonly appId: string;
    }
  | {
      readonly kind: "command";
      readonly id: string;
      readonly label: string;
      /** A symbolic icon from the icon theme. */
      readonly iconName: string;
      readonly argv: ReadonlyArray<string>;
    };

/** An app failed to launch, or a command exited with an error or signal. */
export class LaunchFailed extends Schema.TaggedError<
  LaunchFailed,
  { readonly brand: unique symbol }
>()("LaunchFailed", {
  /** Why it failed, such as "exit code 1" or "app not found". */
  message: Schema.String,
  /** The error a launch threw, if one did. */
  cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * Builds a transient systemd scope unit name following systemd's desktop environment guide:
 * `app-hydatos-<name>-<random>.scope`. Dashes and invalid unit characters in `name` are
 * replaced with `_`, and any leading path or trailing `.desktop` suffix is stripped.
 */
export function scopeUnitName(name: string, random = randomScopeSuffix()): string {
  const base = (name.replace(/\/+$/u, "").split("/").at(-1) ?? "").replace(/\.desktop$/u, "");
  const sanitized = base.replaceAll(/[^A-Za-z0-9._:@]/g, "_").replaceAll(/^_+|_+$/g, "");
  const unitPart = sanitized || "command";

  return `app-hydatos-${unitPart}-${random}.scope`;
}

function randomScopeSuffix(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(4))).toString("hex");
}

/** Launches installed apps and commands in named systemd scopes with Wayland focus tokens. */
export class Launcher extends Context.Service<
  Launcher,
  {
    /** Launches an installed app by its desktop ID and succeeds once launch completes. */
    readonly launchApp: (appId: string) => Effect.Effect<void, LaunchFailed>;
    /** Runs `argv` in a named systemd scope and succeeds once it exits with code 0. */
    readonly runCommand: (argv: ReadonlyArray<string>) => Effect.Effect<void, LaunchFailed>;
    /** Built-in default menu entries (system default Terminal and Files) with no hardcoded products. */
    readonly defaultMenuEntries: Effect.Effect<ReadonlyArray<MenuEntry>>;
  }
>()("hydatos-desktop/services/launcher/launcher") {
  static readonly layer = Layer.effect(
    Launcher,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const resolveDefaultTerminalId = Effect.gen(function* () {
        const fromXdg = yield* spawner
          .string(ChildProcess.make("xdg-terminal-exec", ["--print-id"]))
          .pipe(
            Effect.map((output) => {
              const firstLine = output.trim().split("\n")[0] ?? "";
              // xdg-terminal-exec appends optional `:action` after the desktop ID.
              const desktopId = firstLine.split(":")[0]?.trim() ?? "";

              if (desktopId.length === 0) {
                return null;
              }

              return desktopId;
            }),
            Effect.orElseSucceed(() => null),
          );

        if (fromXdg !== null && GioUnix.DesktopAppInfo.new(fromXdg) !== null) {
          return fromXdg;
        }

        return findInstalledTerminalId();
      });

      const launchApp = Effect.fn("Launcher.launchApp")(function* (appId: string) {
        const desktopId = toDesktopId(appId);
        const appInfo = GioUnix.DesktopAppInfo.new(desktopId);

        if (appInfo === null) {
          return yield* new LaunchFailed({ message: `app not found (${appId})` });
        }

        const launchContext = createLaunchContext();
        // GIO leaves stdin, stdout and stderr closed in the app when the shell's own are
        // close-on-exec, so the app's first opened file or socket becomes its stdout. Give it
        // /dev/null instead, so stray prints can't land in its D-Bus connection.
        const stdinFd = yield* openDevNull("r");
        const stdoutFd = yield* openDevNull("w");
        const stderrFd = yield* openDevNull("w");
        let spawnedPid = 0;

        yield* Effect.try({
          try: () => {
            appInfo.launchUrisAsManagerWithFds(
              [],
              launchContext,
              GLib.SpawnFlags.SEARCH_PATH,
              null,
              (_info, pid) => {
                spawnedPid = pid;
              },
              stdinFd,
              stdoutFd,
              stderrFd,
            );
          },
          catch: (cause) => new LaunchFailed({ message: errorMessage(cause), cause }),
        });

        if (spawnedPid > 0) {
          const scopeName = scopeUnitName(desktopId);
          yield* movePidToSystemdScope(spawnedPid, scopeName, appInfo.getName());
        }
      }, Effect.scoped);

      const runCommand = Effect.fn("Launcher.runCommand")(
        function* (argv: ReadonlyArray<string>) {
          const [program] = argv;

          if (program === undefined) {
            return yield* new LaunchFailed({ message: "empty command" });
          }

          const scopeName = scopeUnitName(program);
          const launchContext = createLaunchContext();
          const activationToken = launchContext?.getStartupNotifyId(null, null) ?? null;

          // Each command gets its own named systemd scope, so it keeps running when the shell
          // stops or restarts. `--expand-environment=no` prevents systemd-run from expanding `$`
          // in arguments such as `sh -c 'echo $HOME'`.
          const command = ChildProcess.make(
            "systemd-run",
            [
              "--user",
              "--scope",
              "--collect",
              "--quiet",
              "--slice=app.slice",
              `--unit=${scopeName}`,
              "--expand-environment=no",
              "--",
              ...argv,
            ],
            // Effect owns a child's lifetime by default: it signals the child's process group
            // once it exits and kills it when interrupted. A launched program must outlive both,
            // so keep it in the shell's process group and unreference its handle.
            {
              detached: false,
              stdin: "ignore",
              stdout: "inherit",
              stderr: "inherit",
              ...activationEnv(activationToken),
            },
          );
          const handle = yield* spawner.spawn(command);
          yield* Effect.asVoid(handle.unref);
          const exitCode = yield* handle.exitCode;

          if (exitCode !== 0) {
            return yield* new LaunchFailed({ message: `exit code ${exitCode}` });
          }
        },
        Effect.scoped,
        Effect.catchTag("PlatformError", (error) =>
          Effect.fail(
            new LaunchFailed({ message: errorMessage(error.cause, error.message), cause: error }),
          ),
        ),
      );

      return Launcher.of({
        launchApp,
        runCommand,

        defaultMenuEntries: Effect.gen(function* () {
          const entries: Array<MenuEntry> = [];
          const terminalId = yield* resolveDefaultTerminalId;

          if (terminalId !== null) {
            entries.push({
              kind: "app",
              id: "terminal",
              label: "Terminal",
              iconName: "utilities-terminal-symbolic",
              appId: terminalId,
            });
          }

          const filesId = Gio.AppInfo.getDefaultForType("inode/directory", false)?.getId() ?? null;

          if (filesId !== null) {
            entries.push({
              kind: "app",
              id: "files",
              label: "Files",
              iconName: "folder-symbolic",
              appId: filesId,
            });
          }

          return entries;
        }),
      });
    }),
  );
}

/**
 * The installed app's own icon from its `.desktop` file: an icon name from the icon theme or an
 * image's absolute path. Null when the app isn't installed or has no icon.
 */
export function appIcon(appId: string): string | null {
  return GioUnix.DesktopAppInfo.new(toDesktopId(appId))?.getIcon()?.toString() ?? null;
}

function toDesktopId(appId: string): string {
  if (appId.endsWith(".desktop")) {
    return appId;
  }

  return `${appId}.desktop`;
}

function errorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (fallback !== undefined) {
    return fallback;
  }

  return String(error);
}

function activationEnv(token: string | null) {
  if (token === null) {
    return {};
  }

  return {
    extendEnv: true,
    env: {
      XDG_ACTIVATION_TOKEN: token,
      DESKTOP_STARTUP_ID: token,
    },
  };
}

/** Opens `/dev/null` for the scope's lifetime and returns its file descriptor. */
function openDevNull(flags: "r" | "w") {
  return Effect.acquireRelease(
    Effect.try({
      try: () => openSync("/dev/null", flags),
      catch: (cause) => new LaunchFailed({ message: errorMessage(cause), cause }),
    }),
    (fd) => Effect.sync(() => closeSync(fd)),
  );
}

function createLaunchContext(): Gdk.AppLaunchContext | null {
  const display = Gdk.Display.getDefault();

  if (display === null) {
    return null;
  }

  return display.getAppLaunchContext();
}

function findInstalledTerminalId(): string | null {
  for (const app of Gio.AppInfo.getAll()) {
    if (!app.shouldShow()) {
      continue;
    }

    const id = app.getId();

    if (id === null) {
      continue;
    }

    const desktopInfo = GioUnix.DesktopAppInfo.new(id);
    const categories = desktopInfo?.getCategories()?.split(";") ?? [];

    if (categories.includes("TerminalEmulator")) {
      return id;
    }
  }

  return null;
}

function movePidToSystemdScope(pid: number, unitName: string, description: string) {
  return Effect.gen(function* () {
    const bus = yield* getSessionBus;

    if (bus === null) {
      return;
    }

    const property = (name: string, value: GLib.Variant) =>
      GLib.Variant.newTuple([GLib.Variant.newString(name), GLib.Variant.newVariant(value)]);
    const properties = GLib.Variant.newArray(new GLib.VariantType("(sv)"), [
      property(
        "PIDs",
        GLib.Variant.newArray(new GLib.VariantType("u"), [GLib.Variant.newUint32(pid)]),
      ),
      property("CollectMode", GLib.Variant.newString("inactive-or-failed")),
      property("Slice", GLib.Variant.newString("app.slice")),
      property("Description", GLib.Variant.newString(description)),
    ]);
    const aux = GLib.Variant.newArray(new GLib.VariantType("(sa(sv))"), []);

    yield* callDBus(bus, {
      busName: SYSTEMD_BUS_NAME,
      objectPath: SYSTEMD_OBJECT_PATH,
      interfaceName: SYSTEMD_MANAGER_INTERFACE,
      method: "StartTransientUnit",
      parameters: GLib.Variant.newTuple([
        GLib.Variant.newString(unitName),
        GLib.Variant.newString("fail"),
        properties,
        aux,
      ]),
      replyType: "(o)",
      timeoutMs: 5000,
    });
  }).pipe(
    // Best effort: the app is already launched (and Flatpak or D-Bus services manage their own
    // units), so don't report a failure if systemd isn't running or the process already moved.
    Effect.catch((error) =>
      Effect.logDebug("Could not move launched app into transient systemd scope", error),
    ),
  );
}
