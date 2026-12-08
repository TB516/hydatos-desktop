import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { GtkWindow } from "@gtkx/jsx/gtk";
import { useCallback, useState } from "react";
import type { Wallpaper } from "../../state/wallpaper.ts";
import { useDesktopFadeIn } from "../components/desktop-fade-in.ts";
import { WallpaperSurface } from "./wallpaper-surface.tsx";

/**
 * One monitor's desktop wallpaper: a layer-shell window on the background layer, under the bar's
 * reserved space too, which fades in once it maps. Its namespace, `hydatos-wallpaper`, lets
 * compositors match it, like niri's `place-within-backdrop` layer rule.
 */
export function WallpaperWindow(props: { monitor: Gdk.Monitor; wallpaper: Wallpaper | null }) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  const fadeIn = useDesktopFadeIn();

  // Runs before GTK first shows the window, which layer-shell requires. The window stays
  // hidden until then.
  const makeLayerSurface = useCallback(
    (window: Gtk.Window | null) => {
      if (window === null) {
        return;
      }

      if (!LayerShell.isLayerWindow(window)) {
        LayerShell.initForWindow(window);
        LayerShell.setNamespace(window, "hydatos-wallpaper");
        LayerShell.setLayer(window, LayerShell.Layer.BACKGROUND);
        // Covers the whole monitor, ignoring the space panels like the bar reserve.
        LayerShell.setExclusiveZone(window, -1);
        LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.NONE);

        for (const edge of [
          LayerShell.Edge.TOP,
          LayerShell.Edge.BOTTOM,
          LayerShell.Edge.LEFT,
          LayerShell.Edge.RIGHT,
        ]) {
          LayerShell.setAnchor(window, edge, true);
        }
      }

      LayerShell.setMonitor(window, props.monitor);
      setIsLayerSurface(true);
    },
    [props.monitor],
  );

  return (
    <GtkWindow ref={makeLayerSurface} visible={isLayerSurface} decorated={false} {...fadeIn}>
      <WallpaperSurface wallpaper={props.wallpaper} />
    </GtkWindow>
  );
}
