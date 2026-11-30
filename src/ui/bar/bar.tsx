import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { css } from "@gtkx/css";
import { GtkBox, GtkCenterBox, GtkWindow } from "@gtkx/jsx/gtk";
import { useCallback, useState } from "react";
import { theme } from "../theme.ts";
import { ClockButton } from "./clock/clock-button.tsx";
import { CommandMenu } from "./command-menu/command-menu.tsx";
import { PrivacyIndicator } from "./privacy/privacy-indicator.tsx";
import { QuickSettings, quickSettingsButtonClass } from "./quick-settings/quick-settings.tsx";
import { SystemTray } from "./tray/system-tray.tsx";

// GNOME's top bar: black, bold, with round buttons that light up on hover and while open. The
// buttons sit straight in the bar, or in the right side's box, where the tray's buttons sit in a
// box of their own and show `.open` instead of `:checked`.
const bar = css`
  background-color: ${theme.barBg};
  color: ${theme.barFg};
  font-weight: bold;

  & > box {
    padding: 0 4px;
  }

  & > box > menubutton > button,
  & > box > box > menubutton > button,
  & > box > box > box > button {
    /* Adwaita's icon buttons are at least 24px wide inside their padding, which would make
       them wider than the rest. */
    min-width: 0;
    min-height: 24px;
    margin: 3px 0;
    padding: 0 9px;
    border-radius: 999px;
    background-color: transparent;
    transition: background-color 150ms;
  }

  /* 14px icons, like the tray's. A menu button's popover sits beside its button rather than
     inside it, so menus keep their own icon size. A tray button holds its menu, so it sizes its
     own icon instead. */
  & > box > menubutton > button,
  & > box > box > menubutton > button {
    -gtk-icon-size: 14px;
  }

  /* Less on the left puts its first icon 12px from the last tray icon's. */
  & > box > box > menubutton.${quickSettingsButtonClass} > button {
    padding: 0 9px 0 7px;
  }

  & > box > menubutton > button:hover,
  & > box > box > menubutton > button:hover,
  & > box > box > box > button:hover {
    background-color: alpha(${theme.barFg}, 0.17);
  }

  & > box > menubutton > button:checked,
  & > box > box > menubutton > button:checked,
  & > box > box > box > button.open {
    background-color: alpha(${theme.barFg}, 0.28);
  }

  & > box > menubutton > button:checked:hover,
  & > box > box > menubutton > button:checked:hover,
  & > box > box > box > button.open:hover {
    background-color: alpha(${theme.barFg}, 0.32);
  }
`;

/** The screen edge a bar sits on. Becomes a setting later. */
export type BarEdge = "top" | "bottom";

/** One monitor's bar: a layer-shell window along the edge that reserves its own space. */
export function Bar(props: { monitor: Gdk.Monitor; edge: BarEdge }) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);

  // Runs before GTK first shows the window, which layer-shell requires. The window stays
  // hidden until then.
  const makeLayerSurface = useCallback(
    (window: Gtk.Window | null) => {
      if (window === null) {
        return;
      }

      if (!LayerShell.isLayerWindow(window)) {
        LayerShell.initForWindow(window);
        LayerShell.setNamespace(window, "hydatos-bar");
        LayerShell.setLayer(window, LayerShell.Layer.TOP);
        LayerShell.autoExclusiveZoneEnable(window);
        // Lets the menus take keyboard focus when they open.
        LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.ON_DEMAND);
        LayerShell.setAnchor(window, LayerShell.Edge.LEFT, true);
        LayerShell.setAnchor(window, LayerShell.Edge.RIGHT, true);
      }

      LayerShell.setAnchor(window, LayerShell.Edge.TOP, props.edge === "top");
      LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, props.edge === "bottom");
      LayerShell.setMonitor(window, props.monitor);
      setIsLayerSurface(true);
    },
    [props.monitor, props.edge],
  );

  return (
    <GtkWindow ref={makeLayerSurface} visible={isLayerSurface} cssClasses={["hydatos-bar", bar]}>
      <GtkCenterBox
        startWidget={<CommandMenu />}
        centerWidget={<ClockButton />}
        endWidget={
          // No gap: the buttons' own padding (and the privacy pill's margin) spaces them.
          <GtkBox spacing={0}>
            <SystemTray />
            <PrivacyIndicator />
            <QuickSettings />
          </GtkBox>
        }
      />
    </GtkWindow>
  );
}
