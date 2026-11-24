import { useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { GtkBox, GtkImage, GtkProgressBar, GtkWindow } from "@gtkx/jsx/gtk";
import { useCallback, useState } from "react";
import { type OsdState, osdState } from "../../state/osd.ts";
import { theme } from "../theme.ts";

const pillWindow = css`
  background-color: transparent;
`;

const pillCard = css`
  padding: 12px 18px;
  border-radius: 999px;
  border: 1px solid ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
`;

const iconOnlyPill = css`
  padding: 0;
  min-width: 46px;
  min-height: 46px;
`;

const levelBar = css`
  min-width: 160px;

  & trough {
    min-height: 6px;
    border-radius: 999px;
    background-color: alpha(${theme.cardFg}, 0.16);
  }

  & progress {
    min-height: 6px;
    border-radius: 999px;
    background-color: var(--accent-bg-color);
  }
`;

/** Bottom-center GNOME-style on-screen display pill for volume, mute and brightness changes. */
export function Osd() {
  const state = useAtomValue(osdState);

  if (state === null) {
    return null;
  }

  return <OsdWindow state={state} />;
}

function OsdWindow(props: { state: OsdState }) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);

  const makeOsdSurface = useCallback((window: Gtk.Window | null) => {
    if (window === null) {
      return;
    }

    if (!LayerShell.isLayerWindow(window)) {
      LayerShell.initForWindow(window);
      LayerShell.setNamespace(window, "hydatos-osd");
      LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
      LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.NONE);
      LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, true);
      LayerShell.setMargin(window, LayerShell.Edge.BOTTOM, 48);
    }

    setIsLayerSurface(true);
  }, []);

  return (
    <GtkWindow
      ref={makeOsdSurface}
      visible={isLayerSurface}
      decorated={false}
      canFocus={false}
      canTarget={false}
      cssClasses={["hydatos-osd-window", pillWindow]}
    >
      <GtkBox
        spacing={12}
        halign={Gtk.Align.CENTER}
        valign={Gtk.Align.CENTER}
        cssClasses={cx("hydatos-osd", pillCard, props.state.level === undefined && iconOnlyPill)}
      >
        <GtkImage
          iconName={props.state.iconName}
          pixelSize={20}
          hexpand={props.state.level === undefined}
          halign={Gtk.Align.CENTER}
          valign={Gtk.Align.CENTER}
        />
        {props.state.level !== undefined && (
          <GtkProgressBar
            fraction={props.state.level}
            valign={Gtk.Align.CENTER}
            accessibleLabel="Level"
            cssClasses={[levelBar]}
          />
        )}
      </GtkBox>
    </GtkWindow>
  );
}
