import * as GLib from "@gtkx/gi/glib";
import { Duration, Result } from "effect";
import { expect, test } from "vitest";
import {
  applySettingsText,
  defaultDocument,
  resolveSettings,
  type SettingsDocument,
  settingsJsonSchema,
} from "./schema.ts";

/** Reads each file's text over the last, from the built-in defaults up, like the shell does. */
function load(...texts: ReadonlyArray<string>) {
  let document: SettingsDocument = defaultDocument;

  for (const text of texts) {
    document = Result.getOrThrow(applySettingsText(document, text));
  }

  return resolveSettings(document);
}

/** The message a broken file over the built-in defaults, and maybe an OS file, fails with. */
function mistake(text: string, osText = "{}") {
  const os = Result.getOrThrow(applySettingsText(defaultDocument, osText));
  const result = applySettingsText(os, text);

  return Result.isFailure(result) ? result.failure : null;
}

test("merges objects key by key over the OS's file, while lists and null replace", () => {
  const os = `{
    // The OS turns screens off with niri, and keeps battery machines awake longer.
    "idle": {
      "battery": { "suspendAfterSeconds": 1200 },
      "screenOffCommand": ["niri", "msg", "action", "power-off-monitors"]
    },
    "commands": [
      { "label": "Files", "app": "org.gnome.Nautilus" },
      { "label": "Backup", "command": ["backup.sh"] }
    ]
  }`;

  const merged = load(
    os,
    `{
      "idle": { "ac": { "lockAfterSeconds": 600 } },
      "commands": [{ "label": "Update", "icon": "update-symbolic", "command": ["update.sh", "-y"] }]
    }`,
  );

  expect(merged.idle).toEqual({
    battery: {
      dimAfter: Duration.seconds(180),
      lockAfter: Duration.seconds(300),
      suspendAfter: Duration.seconds(1200),
    },
    ac: { dimAfter: Duration.seconds(240), lockAfter: Duration.seconds(600), suspendAfter: null },
    screenOffCommand: ["niri", "msg", "action", "power-off-monitors"],
  });
  expect(merged.commands).toEqual([
    {
      kind: "command",
      id: "settings-0",
      label: "Update",
      iconName: "update-symbolic",
      argv: ["update.sh", "-y"],
    },
  ]);

  const turnedOff = load(os, `{ "idle": { "screenOffCommand": null }, "commands": [] }`);

  expect(turnedOff.idle.screenOffCommand).toBeNull();
  expect(turnedOff.idle.battery.suspendAfter).toEqual(Duration.seconds(1200));
  expect(turnedOff.commands).toEqual([]);
});

test("leaves the command menu to the launcher's defaults until a file sets it", () => {
  expect(load("{}").commands).toBeUndefined();
  expect(
    load(`{ "commands": [{ "label": "Files", "app": "org.gnome.Nautilus" }] }`).commands,
  ).toEqual([
    {
      kind: "app",
      id: "settings-0",
      label: "Files",
      iconName: null,
      appId: "org.gnome.Nautilus",
    },
  ]);
});

test("turns off idle steps set to null, and accepts later steps without the ones before", () => {
  const idle = load(`{
    "idle": {
      "ac": { "dimAfterSeconds": null, "lockAfterSeconds": null, "suspendAfterSeconds": 60 },
      "battery": { "dimAfterSeconds": null, "lockAfterSeconds": 30 }
    }
  }`).idle;

  expect(idle.ac).toEqual({ dimAfter: null, lockAfter: null, suspendAfter: Duration.seconds(60) });
  expect(idle.battery).toEqual({
    dimAfter: null,
    lockAfter: Duration.seconds(30),
    suspendAfter: Duration.seconds(900),
  });
});

test("names the line and column of a syntax error", () => {
  expect(mistake(`{\n  "bar": { "edge": "top" },\n}`)).toBe("Invalid JSONC at line 3, column 1");
});

test("names the field and reason of each wrong value, and catches typos", () => {
  expect(
    mistake(`{
      "bar": { "edge": "left", "monitor": "all" },
      "audio": { "maxVolume": 200 },
      "commands": [{ "label": "Files" }]
    }`),
  ).toBe(
    [
      "bar.monitor: Unknown setting",
      'bar.edge: Expected "top" | "bottom"',
      "commands[0].app: Missing",
      "commands[0].command: Missing",
      "audio.maxVolume: Expected a value between 100 and 150",
    ].join("\n"),
  );
});

test("keeps idle steps in order, counting the OS's file under the user's", () => {
  expect(mistake(`{ "idle": { "battery": { "lockAfterSeconds": 60 } } }`)).toBe(
    "idle.battery.lockAfterSeconds: Must be at least dimAfterSeconds (180)",
  );
  expect(
    mistake(
      `{ "idle": { "ac": { "suspendAfterSeconds": 100 } } }`,
      `{ "idle": { "ac": { "lockAfterSeconds": null } } }`,
    ),
  ).toBe("idle.ac.suspendAfterSeconds: Must be at least dimAfterSeconds (240)");
});

test("replaces each wallpaper as a whole, merging monitors by connector over the OS's file", () => {
  const os = `{
    "wallpaper": {
      "default": { "path": "/usr/share/backgrounds/hydatos.png", "fit": "contain" },
      "monitors": {
        "DP-1": { "path": "/usr/share/backgrounds/left.png" },
        "eDP-1": { "color": "#000" }
      },
      "lockScreen": { "path": "/usr/share/backgrounds/lock.png" }
    }
  }`;

  const merged = load(
    os,
    `{
      "wallpaper": {
        "default": { "color": "#1E1E2E" },
        "monitors": { "DP-1": { "color": "#11223344" }, "HDMI-A-1": { "path": "~/Pictures/tv.jpg" } },
        "lockScreen": null
      }
    }`,
  ).wallpaper;

  expect(merged.default).toEqual({ kind: "color", color: "#1E1E2E" });
  expect(merged.monitors).toEqual(
    new Map([
      ["DP-1", { kind: "color", color: "#11223344" }],
      ["eDP-1", { kind: "color", color: "#000" }],
      [
        "HDMI-A-1",
        {
          kind: "image",
          path: GLib.buildFilenamev([GLib.getHomeDir(), "Pictures", "tv.jpg"]),
          fit: "cover",
        },
      ],
    ]),
  );
  expect(merged.lockScreen).toBeNull();

  // Leaving the lock screen out keeps the OS's, and setting default to null clears the OS's default.
  expect(
    load(os, `{ "wallpaper": { "default": { "color": "#fff" } } }`).wallpaper.lockScreen,
  ).toEqual({ kind: "image", path: "/usr/share/backgrounds/lock.png", fit: "cover" });
  expect(load(os, `{ "wallpaper": { "default": null } }`).wallpaper.default).toBeNull();
  expect(load("{}").wallpaper).toEqual({
    default: null,
    monitors: new Map(),
    lockScreen: undefined,
  });
});

test("takes a wallpaper image or a hex color, never both", () => {
  expect(
    mistake(`{
      "wallpaper": {
        "default": { "path": "~/a.png", "color": "#fff" },
        "monitors": { "DP-1": { "color": "#fff", "fit": "cover" } }
      }
    }`),
  ).toBe(
    [
      "wallpaper.default.color: Unknown setting",
      "wallpaper.default.path: Unknown setting",
      "wallpaper.monitors.DP-1.color: Unknown setting",
      "wallpaper.monitors.DP-1.path: Missing",
      "wallpaper.monitors.DP-1.fit: Unknown setting",
    ].join("\n"),
  );

  for (const color of ["white", "#ffff", "#1234567", "1e1e2e"]) {
    expect(mistake(`{ "wallpaper": { "lockScreen": { "color": "${color}" } } }`)).toContain(
      'wallpaper.lockScreen.color: Expected a hex color like "#1e1e2e"',
    );
  }

  for (const badPath of ["wall.jpg", "~", "~bob/wall.jpg", ""]) {
    expect(mistake(`{ "wallpaper": { "default": { "path": "${badPath}" } } }`)).toContain(
      'wallpaper.default.path: Expected an absolute path or one starting with "~/"',
    );
  }
});

// Effect leaves out a pattern whose RegExp has flags JSON Schema can't express, like `i`.
test("generates a JSON Schema that checks hex colors", () => {
  expect(JSON.stringify(settingsJsonSchema())).toContain(
    '"pattern":"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$"',
  );
});
