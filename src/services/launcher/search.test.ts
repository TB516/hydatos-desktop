import { expect, test } from "vitest";
import type { DesktopApp } from "./apps.ts";
import { searchApps } from "./search.ts";

function app(
  name: string,
  fields: Partial<Omit<DesktopApp, "name">> & Pick<DesktopApp, "appId">,
): DesktopApp {
  return { name, genericName: null, description: null, keywords: [], icon: null, ...fields };
}

const files = app("Files", {
  appId: "org.gnome.Nautilus.desktop",
  genericName: "File Manager",
  keywords: ["folder", "manager"],
  description: "Access and organize files",
});
const firefox = app("Firefox", {
  appId: "org.mozilla.firefox.desktop",
  genericName: "Web Browser",
  keywords: ["internet", "www"],
  description: "Browse the World Wide Web",
});
const firmware = app("Firmware", {
  appId: "org.gnome.Firmware.desktop",
  description: "Install firmware on devices",
});
const ghostty = app("Ghostty", {
  appId: "com.mitchellh.ghostty.desktop",
  genericName: "Terminal",
  keywords: ["terminal", "tty", "pty"],
  description: "A terminal emulator",
});
const backups = app("Backups", {
  appId: "org.gnome.DejaDup.desktop",
  description: "Back up your files",
});

const apps = [ghostty, firmware, backups, firefox, files];

function names(results: ReturnType<typeof searchApps>): Array<string> {
  return results.map((result) => result.app.name);
}

test("lists every app by frecency, then by name, before anything is typed", () => {
  const scores = new Map([
    [firefox.appId, 3.5],
    [ghostty.appId, 0.2],
  ]);

  const results = searchApps(apps, "  ", scores);

  expect(names(results)).toEqual(["Firefox", "Ghostty", "Backups", "Files", "Firmware"]);
  expect(results.every((result) => result.nameIndexes.length === 0)).toBe(true);
});

test("ranks a name match above the same word elsewhere and marks the name's matched characters", () => {
  const results = searchApps(apps, "files", new Map());

  expect(names(results)).toEqual(["Files", "Backups"]);
  expect(results.map((result) => result.nameIndexes)).toEqual([[0, 1, 2, 3, 4], []]);
});

test("finds apps by generic name, keywords and desktop ID, and leaves out the rest", () => {
  expect(names(searchApps(apps, "browser", new Map()))).toEqual(["Firefox"]);
  expect(names(searchApps(apps, "tty", new Map()))).toEqual(["Ghostty"]);
  expect(names(searchApps(apps, "nautilus", new Map()))).toEqual(["Files"]);
  expect(searchApps(apps, "zzzz", new Map())).toEqual([]);
});

test("frecency breaks near-ties, but never lifts a weak match over a strong one", () => {
  expect(names(searchApps(apps, "fi", new Map())).slice(0, 3)).toEqual([
    "Files",
    "Firefox",
    "Firmware",
  ]);
  expect(names(searchApps(apps, "fi", new Map([[firmware.appId, 40]]))).slice(0, 3)).toEqual([
    "Firmware",
    "Files",
    "Firefox",
  ]);
  expect(names(searchApps(apps, "files", new Map([[backups.appId, 1000]])))).toEqual([
    "Files",
    "Backups",
  ]);
});

test("matches each word of the query separately, marking the name's part", () => {
  const [result] = searchApps(apps, "web fire", new Map());

  expect(result?.app.name).toBe("Firefox");
  expect(result?.nameIndexes).toEqual([0, 1, 2, 3]);
});

test("ranks name prefixes by frecency regardless of name length, keeping weaker tiers below", () => {
  const disks = app("Disks", { appId: "org.gnome.DiskUtility.desktop" });
  const discord = app("Discord", { appId: "com.discordapp.Discord.desktop" });
  const diskUsage = app("Disk Usage Analyzer", { appId: "org.gnome.baobab.desktop" });
  const fontViewer = app("Font Viewer", { appId: "org.gnome.font-viewer.desktop" });

  // Without usage, shorter prefix matches still win.
  expect(names(searchApps([diskUsage, discord, disks], "dis", new Map()))).toEqual([
    "Disks",
    "Discord",
    "Disk Usage Analyzer",
  ]);

  // Once both are used, higher frecency wins even against a much shorter name.
  expect(
    names(
      searchApps(
        [diskUsage, discord, disks],
        "dis",
        new Map([
          [disks.appId, 1],
          [discord.appId, 11.5],
          [diskUsage.appId, 15],
        ]),
      ),
    ),
  ).toEqual(["Disk Usage Analyzer", "Discord", "Disks"]);

  // A scattered fuzzy match stays below a name prefix regardless of usage.
  expect(names(searchApps([fontViewer, files], "fi", new Map([[fontViewer.appId, 1000]])))).toEqual(
    ["Files", "Font Viewer"],
  );
});

test("ranks exact matches above word-start prefixes, and orders word-starts by frecency", () => {
  const code = app("Code", { appId: "code.desktop" });
  const t3Code = app("T3 Code", { appId: "com.t3tools.t3code.desktop" });
  const vscode = app("Visual Studio Code", { appId: "com.visualstudio.code.desktop" });
  const popTracker = app("PopTracker", { appId: "io.github.black_sliver.PopTracker.desktop" });
  const diskTracker = app("Disks", {
    appId: "org.gnome.DiskUtility.desktop",
    description: "Drive health tracker",
  });

  expect(
    names(
      searchApps(
        [t3Code, vscode, code],
        "code",
        new Map([
          [t3Code.appId, 5],
          [vscode.appId, 20],
        ]),
      ),
    ),
  ).toEqual(["Code", "Visual Studio Code", "T3 Code"]);

  // CamelCase word starts beat description matches even when the description match is heavily used.
  expect(
    names(searchApps([diskTracker, popTracker], "tracker", new Map([[diskTracker.appId, 100]]))),
  ).toEqual(["PopTracker", "Disks"]);
});
