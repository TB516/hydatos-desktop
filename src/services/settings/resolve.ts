import * as GLib from "@gtkx/gi/glib";
import { Duration, Result, Schema, SchemaIssue } from "effect";
import { Jsonc } from "effect/encoding";
import type { MenuEntry } from "../launcher/launcher.ts";
import { COMMAND_ICON, DEFAULT_WALLPAPER_FIT, defaultDocument, SettingsFile } from "./schema.ts";
import type { SettingsDocument } from "./schema.ts";

type IdleProfileFile = SettingsDocument["idle"]["battery"];

type WallpaperSourceFile = NonNullable<SettingsDocument["wallpaper"]["default"]>;

/** Where the bar shows. */
export type BarSettings = SettingsDocument["bar"];

/** Which monitors get a bar. */
export type BarMonitors = BarSettings["monitors"];

/** When each idle step happens, counted from the user's last input. Null skips the step. */
export type IdleProfile = {
  readonly dimAfter: Duration.Duration | null;
  readonly lockAfter: Duration.Duration | null;
  readonly suspendAfter: Duration.Duration | null;
};

/** How the shell behaves while the user is idle. */
export type IdleSettings = {
  readonly battery: IdleProfile;
  readonly ac: IdleProfile;
  /**
   * Turns the screens off right after locking, like niri's `power-off-monitors` action, since
   * Wayland has no common way to do it. Null skips the step.
   */
  readonly screenOffCommand: readonly [command: string, ...args: Array<string>] | null;
};

/** Which of the shell's optional modules run. */
export type ModuleSettings = SettingsDocument["modules"];

/** How an image wallpaper fills a monitor of a different shape. */
export type WallpaperFit = NonNullable<Extract<WallpaperSourceFile, { path: string }>["fit"]>;

/** An image, with `~` expanded, or a solid hex color. */
export type Wallpaper =
  | { readonly kind: "image"; readonly path: string; readonly fit: WallpaperFit }
  | { readonly kind: "color"; readonly color: string };

/** The desktop's and lock screen's wallpapers. */
export type WallpaperSettings = {
  /** The wallpaper on every monitor without one of its own, or null for the plain dark backdrop. */
  readonly default: Wallpaper | null;
  /** Each monitor's own wallpaper, by connector name. */
  readonly monitors: ReadonlyMap<string, Wallpaper>;
  /**
   * The lock screen's wallpaper on every monitor, null for the plain lock background, or
   * undefined for each monitor's desktop wallpaper.
   */
  readonly lockScreen: Wallpaper | null | undefined;
};

/** The shell's settings, resolved from the built-in defaults, the OS's file and the user's. */
export type ShellSettings = {
  readonly bar: BarSettings;
  /** The command menu's entries, or undefined for the launcher's default Terminal and Files. */
  readonly commands: ReadonlyArray<MenuEntry> | undefined;
  readonly audio: {
    /** Percent per volume key press. */
    readonly volumeStep: number;
    /** The loudest the volume goes, in percent. */
    readonly maxVolume: number;
  };
  readonly idle: IdleSettings;
  readonly modules: ModuleSettings;
  readonly wallpaper: WallpaperSettings;
};

/** Turns filled-in settings into what the shell runs on. */
export function resolveSettings(document: SettingsDocument): ShellSettings {
  const lockScreen = document.wallpaper.lockScreen;

  return {
    bar: document.bar,
    commands: document.commands?.map(menuEntry),
    audio: document.audio,
    idle: {
      battery: idleProfile(document.idle.battery),
      ac: idleProfile(document.idle.ac),
      screenOffCommand: document.idle.screenOffCommand,
    },
    modules: document.modules,
    wallpaper: {
      default: document.wallpaper.default === null ? null : wallpaper(document.wallpaper.default),
      monitors: new Map(
        Object.entries(document.wallpaper.monitors).map(([connector, source]) => [
          connector,
          wallpaper(source),
        ]),
      ),
      lockScreen:
        lockScreen === null || lockScreen === undefined ? lockScreen : wallpaper(lockScreen),
    },
  };
}

/** The built-in settings, when no file sets anything. */
export const defaultSettings = resolveSettings(defaultDocument);

/**
 * Reads one settings file's `text` over `base`: objects merge key by key, and lists and other
 * values, `null` included, replace what's below. Fails with a message naming the line and column
 * of a syntax error, or the field and reason of each wrong value, including idle steps that end
 * up out of order once merged.
 */
export function applySettingsText(
  base: SettingsDocument,
  text: string,
): Result.Result<SettingsDocument, string> {
  if (text.trim() === "") {
    return Result.succeed(base);
  }

  const parsed = Jsonc.parse(text);

  if (Result.isFailure(parsed)) {
    return Result.fail(parsed.failure.message);
  }

  const file = decodeFile(parsed.success);

  if (Result.isFailure(file)) {
    return Result.fail(formatIssue(file.failure.issue));
  }

  const merged = mergeFile(base, file.success);
  // The idle steps' order only holds for the merged result, like a user's lock step coming
  // before the OS's dim step.
  const checked = decodeFile({ idle: merged.idle });

  if (Result.isFailure(checked)) {
    return Result.fail(formatIssue(checked.failure.issue));
  }

  return Result.succeed(merged);
}

const decodeFile = Schema.decodeUnknownResult(SettingsFile, {
  onExcessProperty: "error",
  errors: "all",
});

function mergeFile(base: SettingsDocument, file: SettingsFile): SettingsDocument {
  return {
    bar: { ...base.bar, ...file.bar },
    commands: file.commands ?? base.commands,
    audio: { ...base.audio, ...file.audio },
    idle: {
      ...base.idle,
      ...file.idle,
      battery: { ...base.idle.battery, ...file.idle?.battery },
      ac: { ...base.idle.ac, ...file.idle?.ac },
    },
    modules: { ...base.modules, ...file.modules },
    // Each wallpaper replaces the one below as a whole, so a color or null can replace an image.
    wallpaper: {
      default:
        file.wallpaper?.default === undefined ? base.wallpaper.default : file.wallpaper.default,
      monitors: { ...base.wallpaper.monitors, ...file.wallpaper?.monitors },
      lockScreen:
        file.wallpaper?.lockScreen === undefined
          ? base.wallpaper.lockScreen
          : file.wallpaper.lockScreen,
    },
  };
}

function wallpaper(source: WallpaperSourceFile): Wallpaper {
  if ("color" in source) {
    return { kind: "color", color: source.color };
  }

  return { kind: "image", path: expandHome(source.path), fit: source.fit ?? DEFAULT_WALLPAPER_FIT };
}

/** `path` with a leading `~/` turned into the home folder. */
function expandHome(path: string): string {
  if (path.startsWith("~/")) {
    return GLib.buildFilenamev([GLib.getHomeDir(), path.slice(2)]);
  }

  return path;
}

function idleProfile(profile: IdleProfileFile): IdleProfile {
  return {
    dimAfter: seconds(profile.dimAfterSeconds),
    lockAfter: seconds(profile.lockAfterSeconds),
    suspendAfter: seconds(profile.suspendAfterSeconds),
  };
}

function seconds(value: number | null): Duration.Duration | null {
  return value === null ? null : Duration.seconds(value);
}

function menuEntry(entry: NonNullable<SettingsFile["commands"]>[number], index: number): MenuEntry {
  if ("app" in entry) {
    return {
      kind: "app",
      id: `settings-${index}`,
      label: entry.label,
      // The command menu shows the app's own icon instead.
      iconName: entry.icon ?? null,
      appId: entry.app,
    };
  }

  return {
    kind: "command",
    id: `settings-${index}`,
    label: entry.label,
    iconName: entry.icon ?? COMMAND_ICON,
    argv: entry.command,
  };
}

const formatter = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => {
    if (issue._tag === "UnexpectedKey") {
      return "Unknown setting";
    }

    if (issue._tag === "MissingKey") {
      return "Missing";
    }

    return SchemaIssue.defaultLeafHook(issue);
  },
});

/** One line per problem, each led by the field it's in, like `bar.monitors[0]: Missing`. */
function formatIssue(issue: SchemaIssue.Issue): string {
  return formatter(issue)
    .issues.map((problem) => {
      const field = fieldPath(problem.path ?? []);

      return field === "" ? problem.message : `${field}: ${problem.message}`;
    })
    .join("\n");
}

function fieldPath(path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>): string {
  let field = "";

  for (const segment of path) {
    const key = typeof segment === "object" ? segment.key : segment;

    if (typeof key === "number") {
      field += `[${key}]`;
    } else {
      field += field === "" ? String(key) : `.${String(key)}`;
    }
  }

  return field;
}
