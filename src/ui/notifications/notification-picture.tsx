import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkImage } from "@gtkx/jsx/gtk";
import { useMemo } from "react";
import type { NotificationImage, NotificationPixels } from "../../state/notifications.ts";
import { isThemedIcon } from "../bar/tray/tray-icon.tsx";
import { theme } from "../theme.ts";

const IMAGE_SIZE = 32;
/** Shown for a notification without a picture, or one that can't be drawn. */
const FALLBACK_ICON = "preferences-system-notifications-symbolic";

const image = css`
  border-radius: ${theme.radiusImage};
`;

// Avoids rebuilding the texture when the same notification re-renders.
const pixelTextures = new WeakMap<Uint8Array, Gdk.Texture>();

/**
 * A notification's picture: the image an app sent, the file it named, or its themed icon, in a
 * 32-pixel square. A notification without one, or with an icon the theme lacks, gets a generic
 * notification icon.
 */
export function NotificationPicture(props: { image: NotificationImage | null }) {
  const { image: picture } = props;
  const fileIcon = useMemo(
    () => (picture?.kind === "file" ? Gio.FileIcon.new(Gio.File.newForPath(picture.path)) : null),
    [picture],
  );

  if (picture?.kind === "pixels") {
    return (
      <GtkImage
        paintable={pixelsTexture(picture)}
        pixelSize={IMAGE_SIZE}
        valign={Gtk.Align.START}
        cssClasses={[image]}
      />
    );
  }

  if (fileIcon !== null) {
    return (
      <GtkImage
        gicon={fileIcon}
        pixelSize={IMAGE_SIZE}
        valign={Gtk.Align.START}
        cssClasses={[image]}
      />
    );
  }

  const iconName =
    picture?.kind === "icon" && isThemedIcon(picture.iconName) ? picture.iconName : FALLBACK_ICON;

  return <GtkImage iconName={iconName} pixelSize={IMAGE_SIZE} valign={Gtk.Align.START} />;
}

function pixelsTexture(pixels: NotificationPixels): Gdk.Texture {
  const cached = pixelTextures.get(pixels.bytes);

  if (cached !== undefined) {
    return cached;
  }

  // The spec's `image-data` is GdkPixbuf's layout: straight, not premultiplied, alpha.
  const texture = Gdk.MemoryTexture.new(
    pixels.width,
    pixels.height,
    pixels.hasAlpha ? Gdk.MemoryFormat.R8G8B8A8 : Gdk.MemoryFormat.R8G8B8,
    new GLib.Bytes(pixels.bytes),
    pixels.rowstride,
  );
  pixelTextures.set(pixels.bytes, texture);

  return texture;
}
