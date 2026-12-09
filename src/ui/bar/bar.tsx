import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { css } from "@gtkx/css";
import { GtkBox, GtkCenterBox, GtkEventControllerLegacy, GtkWindow } from "@gtkx/jsx/gtk";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BarEdge } from "../../state/settings.ts";
import { BarDropdownEdge, BarDropdownTracker } from "../components/bar-dropdown.tsx";
import { useDesktopFadeIn } from "../components/desktop-fade-in.tsx";
import { theme } from "../theme.ts";
import { ClockButton } from "./clock/clock-button.tsx";
import { CommandMenu } from "./command-menu/command-menu.tsx";
import { PrivacyIndicator } from "./privacy/privacy-indicator.tsx";
import { QuickSettings, quickSettingsButtonClass } from "./quick-settings/quick-settings.tsx";
import { SystemTray } from "./tray/system-tray.tsx";
import { UpdateIndicator } from "./update/update-indicator.tsx";

// GNOME's top bar: black, bold, with round buttons that light up on hover and while open. The
// buttons sit straight in the bar, or in the left or right side's box, where the tray's buttons
// sit in a box of their own and show `.open` instead of `:checked`.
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

// How long after a press ends the bar keeps taking the keyboard, for a dropdown it opens to count.
const pressGraceMs = 300;

/**
 * One monitor's bar: a layer-shell window along the edge that reserves its own space.
 *
 * The bar takes the keyboard only while one of its dropdowns is open. Left on, niri keeps the
 * keyboard on the bar after a dropdown closes, so Alt+Tab stops working until a window is clicked.
 * A dropdown's popup only gets the keyboard, for Escape and arrow keys, if the bar already
 * allowed it when the popup opened, and gtk4-layer-shell only applies a change on the bar's next
 * frame. So a press on the bar allows it ahead of the release that opens a dropdown, and keeps it
 * a moment after.
 */
export function Bar(props: { monitor: Gdk.Monitor; edge: BarEdge }) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);
  const openDropdowns = useRef(0);
  const isPressed = useRef(false);
  const pressGrace = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const updateKeyboardMode = useCallback(() => {
    const window = windowRef.current;

    if (window === null || !LayerShell.isLayerWindow(window)) {
      return;
    }

    const takesKeyboard = openDropdowns.current > 0 || isPressed.current;
    LayerShell.setKeyboardMode(
      window,
      takesKeyboard ? LayerShell.KeyboardMode.ON_DEMAND : LayerShell.KeyboardMode.NONE,
    );
  }, []);

  const trackDropdown = useCallback(() => {
    openDropdowns.current += 1;
    updateKeyboardMode();

    return () => {
      openDropdowns.current -= 1;
      updateKeyboardMode();
    };
  }, [updateKeyboardMode]);

  useEffect(() => () => clearTimeout(pressGrace.current), []);

  // Raw events, since the buttons' own gestures claim presses before a gesture here would end.
  const followPresses = (event: Gdk.Event) => {
    const type = event.getEventType();

    if (type === Gdk.EventType.BUTTON_PRESS || type === Gdk.EventType.TOUCH_BEGIN) {
      clearTimeout(pressGrace.current);
      isPressed.current = true;
      updateKeyboardMode();
    }

    if (
      type === Gdk.EventType.BUTTON_RELEASE ||
      type === Gdk.EventType.TOUCH_END ||
      type === Gdk.EventType.TOUCH_CANCEL ||
      type === Gdk.EventType.GRAB_BROKEN
    ) {
      clearTimeout(pressGrace.current);
      pressGrace.current = setTimeout(() => {
        isPressed.current = false;
        updateKeyboardMode();
      }, pressGraceMs);
    }

    return false;
  };

  // A bar has nothing to load, so it is ready once it maps.
  const fadeIn = useDesktopFadeIn(true);
  const { hide } = fadeIn;

  // Runs before GTK first shows the window, which layer-shell requires. The window stays
  // hidden until then.
  const makeLayerSurface = useCallback(
    (window: Gtk.Window | null) => {
      windowRef.current = window;

      if (window === null) {
        return;
      }

      hide(window);

      if (!LayerShell.isLayerWindow(window)) {
        LayerShell.initForWindow(window);
        LayerShell.setNamespace(window, "hydatos-bar");
        LayerShell.setLayer(window, LayerShell.Layer.TOP);
        LayerShell.autoExclusiveZoneEnable(window);
        LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.NONE);
        LayerShell.setAnchor(window, LayerShell.Edge.LEFT, true);
        LayerShell.setAnchor(window, LayerShell.Edge.RIGHT, true);
      }

      LayerShell.setAnchor(window, LayerShell.Edge.TOP, props.edge === "top");
      LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, props.edge === "bottom");
      LayerShell.setMonitor(window, props.monitor);
      setIsLayerSurface(true);
    },
    [props.monitor, props.edge, hide],
  );

  return (
    <GtkWindow
      ref={makeLayerSurface}
      visible={isLayerSurface}
      cssClasses={["hydatos-bar", bar]}
      onMap={fadeIn.onMap}
      controllers={
        <GtkEventControllerLegacy
          propagationPhase={Gtk.PropagationPhase.CAPTURE}
          onEvent={followPresses}
        />
      }
    >
      <BarDropdownTracker value={trackDropdown}>
        <BarDropdownEdge value={props.edge}>
          <GtkCenterBox
            startWidget={
              // No gap: the update pill's margin spaces it from the command menu.
              <GtkBox spacing={0}>
                <CommandMenu />
                <UpdateIndicator />
              </GtkBox>
            }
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
        </BarDropdownEdge>
      </BarDropdownTracker>
    </GtkWindow>
  );
}
