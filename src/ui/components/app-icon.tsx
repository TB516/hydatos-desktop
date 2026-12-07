import * as Gio from "@gtkx/gi/gio";
import { GtkImage } from "@gtkx/jsx/gtk";
import { useMemo } from "react";
import { isThemedIcon } from "../bar/tray/tray-icon.tsx";

/** Shown for an app with no icon, or one the icon theme doesn't have. */
const FALLBACK_ICON = "application-x-executable-symbolic";

/**
 * An app's icon at `pixelSize`, as its `.desktop` file gives it: an image's absolute path or an
 * icon name from the icon theme, else a generic app icon.
 */
export function AppIcon(props: { icon: string | null; pixelSize: number }) {
  const { icon, pixelSize } = props;
  const fileIcon = useMemo(
    () =>
      icon !== null && icon.startsWith("/") ? Gio.FileIcon.new(Gio.File.newForPath(icon)) : null,
    [icon],
  );

  if (fileIcon !== null) {
    return <GtkImage gicon={fileIcon} pixelSize={pixelSize} />;
  }

  const iconName = icon !== null && isThemedIcon(icon) ? icon : FALLBACK_ICON;

  return <GtkImage iconName={iconName} pixelSize={pixelSize} />;
}
