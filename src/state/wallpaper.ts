import type * as Gdk from "@gtkx/gi/gdk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { Wallpaper, WallpaperFit } from "../services/settings/resolve.ts";
import { loadWallpaperTexture } from "../services/wallpaper.ts";
import type { ShellSettings } from "./settings.ts";

export type { Wallpaper, WallpaperFit };

/**
 * The image at each path as a texture, or null when it can't be shown. Decoded off the main
 * thread once while anything shows it, so every monitor and the lock screen share it, and again
 * after nothing has, which picks up a changed file. A decode nothing waits for any more, like
 * after a quick change to another wallpaper, is cancelled.
 */
const wallpaperTexture = Atom.family((path: string) => Atom.make(loadWallpaperTexture(path)));

const noTexture = Atom.make(AsyncResult.success<Gdk.Texture | null>(null));

/** The texture `wallpaper` shows, which is null for a solid color or no wallpaper. */
export function wallpaperImage(wallpaper: Wallpaper | null) {
  return wallpaper?.kind === "image" ? wallpaperTexture(wallpaper.path) : noTexture;
}

/** The desktop wallpaper of the monitor with `connector`: its own, the default, or null for the plain backdrop. */
export function desktopWallpaper(
  settings: ShellSettings,
  connector: string | null,
): Wallpaper | null {
  const own = connector === null ? undefined : settings.wallpaper.monitors.get(connector);

  return own ?? settings.wallpaper.default;
}

/**
 * The lock screen's wallpaper on the monitor with `connector`, or null for the plain lock
 * background: the lock screen's own, else the monitor's desktop wallpaper while the wallpaper
 * module is on.
 */
export function lockWallpaper(settings: ShellSettings, connector: string | null): Wallpaper | null {
  const { lockScreen } = settings.wallpaper;

  if (lockScreen === null || (lockScreen === undefined && !settings.modules.wallpaper)) {
    return null;
  }

  return lockScreen ?? desktopWallpaper(settings, connector);
}
