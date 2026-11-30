import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkImage } from "@gtkx/jsx/gtk";
import type { TrayItem, TrayPixmap } from "../../../state/tray.ts";

/** The icon size in the bar, in logical pixels. */
const ICON_SIZE = 14;
/** Shown for an item whose icon can't be found or drawn. */
const FALLBACK_ICON = "application-x-executable-symbolic";
/** The scale app icons are looked up at, which stays sharp on 1× and 2× screens alike. */
const LOOKUP_SCALE = 2;

// Apps resend their pixmaps with every icon change, so a texture is built once per pixmap.
const pixmapTextures = new WeakMap<Uint8Array, Gdk.Texture>();

/**
 * A tray item's icon at `ICON_SIZE` and in full color: its icon name from the app's own icon
 * folder or the icon theme, else the pixmap that stays sharp at `LOOKUP_SCALE`, else a generic
 * app icon.
 */
export function TrayIcon(props: { item: TrayItem }) {
  const { iconName, iconThemePath, iconPixmaps } = props.item;
  const appIcon =
    iconName !== null && iconThemePath !== null ? lookupAppIcon(iconName, iconThemePath) : null;

  if (appIcon !== null) {
    return <GtkImage paintable={appIcon} pixelSize={ICON_SIZE} />;
  }

  if (iconName !== null && isThemedIcon(iconName)) {
    return <GtkImage iconName={iconName} pixelSize={ICON_SIZE} />;
  }

  const pixmap = closestPixmap(iconPixmaps);

  if (pixmap !== null) {
    return <GtkImage paintable={pixmapTexture(pixmap)} pixelSize={ICON_SIZE} />;
  }

  return <GtkImage iconName={FALLBACK_ICON} pixelSize={ICON_SIZE} />;
}

function lookupAppIcon(iconName: string, folder: string): Gtk.IconPaintable | null {
  // A theme of its own keeps one app's icons out of another's lookups and the shell's theme. It's
  // built fresh each time because apps write new files into the folder before sending `NewIcon`,
  // and a kept theme would still see the folder as it was. GTK finds icons both in hicolor's
  // layout and straight inside a search path folder.
  const iconTheme = new Gtk.IconTheme({ searchPath: [folder], themeName: "hicolor" });

  if (!iconTheme.hasIcon(iconName)) {
    return null;
  }

  return iconTheme.lookupIcon(
    iconName,
    null,
    ICON_SIZE,
    LOOKUP_SCALE,
    Gtk.TextDirection.NONE,
    Gtk.IconLookupFlags.NONE,
  );
}

/** Whether the default icon theme has `iconName`. */
export function isThemedIcon(iconName: string): boolean {
  const display = Gdk.Display.getDefault();

  return display !== null && Gtk.IconTheme.getForDisplay(display).hasIcon(iconName);
}

/** The smallest pixmap at least `LOOKUP_SCALE` times the icon size, else the largest. */
function closestPixmap(pixmaps: ReadonlyArray<TrayPixmap>): TrayPixmap | null {
  const bySize = pixmaps.toSorted((a, b) => a.width - b.width);

  return bySize.find((pixmap) => pixmap.width >= ICON_SIZE * LOOKUP_SCALE) ?? bySize.at(-1) ?? null;
}

function pixmapTexture(pixmap: TrayPixmap): Gdk.Texture {
  const cached = pixmapTextures.get(pixmap.bytes);

  if (cached !== undefined) {
    return cached;
  }

  // The spec's ARGB32 in network byte order is GDK's straight, non-premultiplied A8R8G8B8.
  const texture = Gdk.MemoryTexture.new(
    pixmap.width,
    pixmap.height,
    Gdk.MemoryFormat.A8R8G8B8,
    new GLib.Bytes(pixmap.bytes),
    pixmap.width * 4,
  );
  pixmapTextures.set(pixmap.bytes, texture);

  return texture;
}
