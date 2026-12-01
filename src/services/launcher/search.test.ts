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
