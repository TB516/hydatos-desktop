import { JsonSchema, Schema } from "effect";

/**
 * The built-in defaults, which apply under the OS's and the user's files. They pick no products,
 * so the command menu's defaults come from the launcher.
 */
const builtInDefaults = {
  bar: { edge: "top", monitors: "first" },
  commands: undefined,
  audio: { volumeStep: 5, maxVolume: 100 },
  idle: {
    battery: { dimAfterSeconds: 180, lockAfterSeconds: 300, suspendAfterSeconds: 900 },
    ac: { dimAfterSeconds: 240, lockAfterSeconds: 300, suspendAfterSeconds: null },
    screenOffCommand: null,
  },
  modules: {
    lockScreen: true,
    idle: true,
    polkit: true,
    notifications: true,
    launcher: true,
    wallpaper: true,
    tailscale: true,
  },
  wallpaper: { default: null, monitors: {}, lockScreen: undefined },
} as const;

/** How an image wallpaper fills its monitor when a file doesn't say. */
export const DEFAULT_WALLPAPER_FIT = "cover";

/** The icon of a command menu entry that runs a command line and names no icon. */
export const COMMAND_ICON = "utilities-terminal-symbolic";

const Seconds = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));

const BarEdge = Schema.Literals(["top", "bottom"]).annotate({
  title: "Edge",
  description: "The screen edge the bar sits on.",
  default: builtInDefaults.bar.edge,
});

const BarMonitors = Schema.Union([
  Schema.Literals(["first", "all"]),
  Schema.NonEmptyArray(Schema.NonEmptyString),
]).annotate({
  title: "Monitors",
  description:
    'Which monitors get a bar: "first" for the first one the shell sees, "all" for every monitor, or a list of connector names like ["DP-1", "eDP-1"], in that order. When none of the named monitors is connected, the first monitor gets the bar.',
  default: builtInDefaults.bar.monitors,
});

const Bar = Schema.Struct({
  edge: Schema.optionalKey(BarEdge),
  monitors: Schema.optionalKey(BarMonitors),
}).annotate({ title: "Bar", description: "Where the bar shows." });

const CommandLabel = Schema.NonEmptyString.annotate({
  title: "Label",
  description: "The entry's name in the command menu.",
});

const CommandIcon = Schema.NonEmptyString.annotate({
  title: "Icon",
  description: "A symbolic icon name from the icon theme.",
});

const AppCommand = Schema.Struct({
  label: CommandLabel,
  icon: Schema.optionalKey(
    CommandIcon.annotate({
      description:
        "A symbolic icon name from the icon theme. Defaults to the app's own icon from its .desktop file.",
    }),
  ),
  app: Schema.NonEmptyString.annotate({
    title: "App",
    description: 'An installed app\'s ID, like "org.gnome.Nautilus".',
  }),
}).annotate({ title: "App", description: "Launches an installed app." });

const LineCommand = Schema.Struct({
  label: CommandLabel,
  icon: Schema.optionalKey(CommandIcon.annotate({ default: COMMAND_ICON })),
  command: Schema.NonEmptyArray(Schema.NonEmptyString).annotate({
    title: "Command",
    description: 'The program and its arguments, like ["xdg-open", "/home/me/Downloads"].',
  }),
}).annotate({ title: "Command", description: "Runs a command line." });

const Commands = Schema.Array(Schema.Union([AppCommand, LineCommand])).annotate({
  title: "Commands",
  description:
    "The command menu's entries, in order. Replaces the default Terminal and Files entries, and the OS's entries, as a whole.",
});

const Audio = Schema.Struct({
  volumeStep: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 25 })).annotate({
      title: "Volume step",
      description: "How far one volume key press moves the volume, in percent.",
      default: builtInDefaults.audio.volumeStep,
    }),
  ),
  maxVolume: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 100, maximum: 150 })).annotate({
      title: "Maximum volume",
      description:
        "The loudest the volume keys and slider go, in percent. Above 100 overamplifies.",
      default: builtInDefaults.audio.maxVolume,
    }),
  ),
}).annotate({ title: "Audio", description: "The volume keys and slider." });

type IdleStepName = "dimAfterSeconds" | "lockAfterSeconds" | "suspendAfterSeconds";

/** Each idle step comes no earlier than the one before it that's turned on. */
const idleStepsInOrder = Schema.makeFilter(
  (profile: { readonly [Step in IdleStepName]?: number | null }) => {
    const dim = profile.dimAfterSeconds ?? null;
    const lock = profile.lockAfterSeconds ?? null;
    const suspend = profile.suspendAfterSeconds ?? null;
    const issues: Array<Schema.FilterIssue> = [];

    if (dim !== null && lock !== null && lock < dim) {
      issues.push({
        path: ["lockAfterSeconds"],
        issue: `Must be at least dimAfterSeconds (${dim})`,
      });
    }

    // Without a lock step, suspending only has to come after dimming.
    const [previousName, previous] =
      lock === null ? ["dimAfterSeconds", dim] : ["lockAfterSeconds", lock];

    if (suspend !== null && previous !== null && suspend < previous) {
      issues.push({
        path: ["suspendAfterSeconds"],
        issue: `Must be at least ${previousName} (${previous})`,
      });
    }

    return issues;
  },
);

const IdleStep = (description: string, fallback: number | null) =>
  Schema.optionalKey(
    Schema.NullOr(Seconds).annotate({
      description: `${description}, in seconds of no input. null turns it off.`,
      default: fallback,
    }),
  );

const IdleProfile = (
  title: string,
  description: string,
  defaults: { readonly [Step in IdleStepName]: number | null },
) =>
  Schema.Struct({
    dimAfterSeconds: IdleStep("When the screen dims", defaults.dimAfterSeconds),
    lockAfterSeconds: IdleStep(
      "When the session locks and the screens turn off",
      defaults.lockAfterSeconds,
    ),
    suspendAfterSeconds: IdleStep("When the computer suspends", defaults.suspendAfterSeconds),
  })
    .annotate({ title, description })
    .check(idleStepsInOrder);

const Idle = Schema.Struct({
  battery: Schema.optionalKey(
    IdleProfile("On battery", "Idle steps on battery power.", builtInDefaults.idle.battery),
  ),
  ac: Schema.optionalKey(
    IdleProfile("On AC", "Idle steps while plugged in, or on a desktop.", builtInDefaults.idle.ac),
  ),
  screenOffCommand: Schema.optionalKey(
    Schema.NullOr(Schema.NonEmptyArray(Schema.NonEmptyString)).annotate({
      title: "Screen off command",
      description:
        'Turns the screens off after locking, like ["niri", "msg", "action", "power-off-monitors"], since Wayland has no common way to. null skips it.',
      default: builtInDefaults.idle.screenOffCommand,
    }),
  ),
}).annotate({
  title: "Idle",
  description:
    "What happens while you're away. Apps playing video hold it off, and so does Keep Awake.",
});

const ModuleToggle = (title: string, description: string) =>
  Schema.optionalKey(Schema.Boolean.annotate({ title, description, default: true }));

const Modules = Schema.Struct({
  lockScreen: ModuleToggle(
    "Lock screen",
    "The shell's lock screen. Off leaves locking to another tool.",
  ),
  idle: ModuleToggle("Idle", "Dimming, locking and suspending while idle."),
  polkit: ModuleToggle("Polkit", "The shell's password prompts for system changes."),
  notifications: ModuleToggle(
    "Notifications",
    "The shell's notification banners and list, and its notification daemon.",
  ),
  launcher: ModuleToggle("Launcher", "The app launcher."),
  wallpaper: ModuleToggle(
    "Wallpaper",
    "The desktop wallpaper behind windows. Off leaves the desktop to another tool.",
  ),
  tailscale: ModuleToggle(
    "Tailscale",
    "The Tailscale quick toggle, shown while tailscaled is running and logged in.",
  ),
}).annotate({
  title: "Modules",
  description: "Parts of the shell you can turn off, to use a separate tool instead.",
});

const ImageWallpaper = Schema.Struct({
  path: Schema.String.check(
    Schema.isPattern(/^(?:\/|~\/).+/u, {
      message: 'Expected an absolute path or one starting with "~/"',
    }),
  ).annotate({
    title: "Path",
    description:
      'An absolute path to the image file, or one starting with "~/", like "~/Pictures/mountains.jpg".',
  }),
  fit: Schema.optionalKey(
    Schema.Literals(["cover", "contain", "fill"]).annotate({
      title: "Fit",
      description:
        'How the image fills a screen of a different shape: "cover" fills it and crops the edges, "contain" shows the whole image with bars, and "fill" stretches it.',
      default: DEFAULT_WALLPAPER_FIT,
    }),
  ),
}).annotate({ title: "Image", description: "An image file." });

const ColorWallpaper = Schema.Struct({
  color: Schema.String.check(
    Schema.isPattern(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u, {
      message: 'Expected a hex color like "#1e1e2e"',
    }),
  ).annotate({
    title: "Color",
    description: 'A hex color: "#rgb", "#rrggbb", or "#rrggbbaa".',
  }),
}).annotate({ title: "Color", description: "A solid color." });

/** An image or a solid color, never both. */
const WallpaperSource = Schema.Union([ImageWallpaper, ColorWallpaper]).annotate({
  title: "Wallpaper",
  description:
    'An image, like { "path": "~/Pictures/mountains.jpg" }, or a solid color, like { "color": "#1e1e2e" }.',
});

const WallpaperSection = Schema.Struct({
  default: Schema.optionalKey(
    Schema.NullOr(WallpaperSource).annotate({
      title: "Default",
      description:
        "The wallpaper on every monitor without one of its own, or null for the plain dark background.",
      default: builtInDefaults.wallpaper.default,
    }),
  ),
  monitors: Schema.optionalKey(
    Schema.Record(Schema.NonEmptyString, WallpaperSource).annotate({
      title: "Monitors",
      description:
        'Wallpapers for single monitors, by connector name, like { "DP-1": { "path": "~/Pictures/left.png" } }.',
      default: builtInDefaults.wallpaper.monitors,
    }),
  ),
  lockScreen: Schema.optionalKey(
    Schema.NullOr(WallpaperSource).annotate({
      title: "Lock screen",
      description:
        "The lock screen's wallpaper on every monitor, blurred and dimmed so the clock stays readable. Left out, each monitor shows its desktop wallpaper while the wallpaper module is on. null shows the plain dark background.",
    }),
  ),
}).annotate({
  title: "Wallpaper",
  description: "The desktop's and lock screen's wallpapers.",
});

/**
 * One settings file, `settings.jsonc`, where every field may be left out. Unknown keys are
 * rejected, so a typo never goes unnoticed.
 */
export const SettingsFile = Schema.Struct({
  $schema: Schema.optionalKey(
    Schema.String.annotate({ description: "The JSON Schema an editor checks this file with." }),
  ),
  bar: Schema.optionalKey(Bar),
  commands: Schema.optionalKey(Commands),
  audio: Schema.optionalKey(Audio),
  idle: Schema.optionalKey(Idle),
  modules: Schema.optionalKey(Modules),
  wallpaper: Schema.optionalKey(WallpaperSection),
}).annotate({
  title: "Hydatos Shell settings",
  description:
    "~/.config/hydatos-shell/settings.jsonc. Objects merge over the OS's defaults key by key, while lists and other values replace them.",
});

export type SettingsFile = typeof SettingsFile.Type;

type IdleProfileFile = NonNullable<NonNullable<SettingsFile["idle"]>["battery"]>;

type WallpaperFile = NonNullable<SettingsFile["wallpaper"]>;

type WallpaperSourceFile = NonNullable<WallpaperFile["default"]>;

/** Settings with every field filled in from the layers below, in the files' own shape. */
export type SettingsDocument = {
  readonly bar: Required<NonNullable<SettingsFile["bar"]>>;
  /** Undefined until a file sets it, for the launcher's defaults. */
  readonly commands: SettingsFile["commands"];
  readonly audio: Required<NonNullable<SettingsFile["audio"]>>;
  readonly idle: {
    readonly battery: Required<IdleProfileFile>;
    readonly ac: Required<IdleProfileFile>;
    readonly screenOffCommand: Exclude<
      NonNullable<SettingsFile["idle"]>["screenOffCommand"],
      undefined
    >;
  };
  readonly modules: Required<NonNullable<SettingsFile["modules"]>>;
  readonly wallpaper: {
    readonly default: WallpaperSourceFile | null;
    readonly monitors: NonNullable<WallpaperFile["monitors"]>;
    /** Undefined until a file sets it, for each monitor's desktop wallpaper. */
    readonly lockScreen: WallpaperFile["lockScreen"];
  };
};

/** The built-in defaults, under every settings file. */
export const defaultDocument: SettingsDocument = builtInDefaults;

/** The JSON Schema editors check `settings.jsonc` with, generated from `SettingsFile`. */
export function settingsJsonSchema(): JsonSchema.JsonSchema {
  const document = Schema.toJsonSchemaDocument(SettingsFile, { onExcessProperty: "error" });
  const schema: JsonSchema.JsonSchema = {
    $schema: JsonSchema.META_SCHEMA_URI_DRAFT_2020_12,
    ...document.schema,
  };

  if (Object.keys(document.definitions).length === 0) {
    return schema;
  }

  return { ...schema, $defs: document.definitions };
}
