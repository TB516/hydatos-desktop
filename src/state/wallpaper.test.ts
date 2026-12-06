import { Result } from "effect";
import { expect, test } from "vitest";
import { applySettingsText, resolveSettings } from "../services/settings/resolve.ts";
import { defaultDocument } from "../services/settings/schema.ts";
import { desktopWallpaper, lockWallpaper } from "./wallpaper.ts";

function settings(text: string) {
  return resolveSettings(Result.getOrThrow(applySettingsText(defaultDocument, text)));
}

const left = { kind: "image", path: "/left.png", fit: "cover" } as const;
const blue = { kind: "color", color: "#0000ff" } as const;

test("gives each monitor its own wallpaper, or the default", () => {
  const wallpapers = settings(`{
    "wallpaper": { "default": { "color": "#0000ff" }, "monitors": { "DP-1": { "path": "/left.png" } } }
  }`);

  expect(desktopWallpaper(wallpapers, "DP-1")).toEqual(left);
  expect(desktopWallpaper(wallpapers, "DP-2")).toEqual(blue);
  expect(desktopWallpaper(wallpapers, null)).toEqual(blue);
  // Connector names never reach the object's prototype.
  expect(desktopWallpaper(wallpapers, "toString")).toEqual(blue);
});

test("puts each monitor's desktop wallpaper on the lock screen while the wallpaper module is on", () => {
  const monitors = `"monitors": { "DP-1": { "path": "/left.png" } }`;

  expect(lockWallpaper(settings(`{ "wallpaper": { ${monitors} } }`), "DP-1")).toEqual(left);
  // The built-in default leaves the plain lock background, which the user stylesheet colors.
  expect(lockWallpaper(settings(`{ "wallpaper": { ${monitors} } }`), "DP-2")).toBeNull();
  expect(
    lockWallpaper(
      settings(`{ "modules": { "wallpaper": false }, "wallpaper": { ${monitors} } }`),
      "DP-1",
    ),
  ).toBeNull();
});

test("uses the lock screen's own wallpaper on every monitor, even with the module off, or none", () => {
  const own = settings(`{
    "modules": { "wallpaper": false },
    "wallpaper": { "monitors": { "DP-1": { "path": "/left.png" } }, "lockScreen": { "color": "#0000ff" } }
  }`);

  expect(lockWallpaper(own, "DP-1")).toEqual(blue);
  expect(lockWallpaper(own, "DP-2")).toEqual(blue);
  expect(
    lockWallpaper(
      settings(`{ "wallpaper": { "default": { "path": "/left.png" }, "lockScreen": null } }`),
      "DP-1",
    ),
  ).toBeNull();
});
