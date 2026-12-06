import { useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { GtkBox, GtkImage, GtkProgressBar, GtkRevealer, GtkWindow } from "@gtkx/jsx/gtk";
import { useCallback, useEffect, useRef, useState } from "react";
import { osdState } from "../../state/osd.ts";
import type { OsdState } from "../../state/osd.ts";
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
  box-shadow: ${theme.shadowFloating};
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

const warningBar = css`
  & progress {
    background-color: var(--warning-color);
  }
`;

/**
 * Bottom-center GNOME-style on-screen display pill for volume, mute and brightness changes. It fades
 * in and out, and keeps showing the last pill while it fades out.
 */
export function Osd() {
  const state = useAtomValue(osdState);
  const [shown, setShown] = useState(state);
  const hide = useCallback(() => setShown(null), []);

  if (state !== null && state !== shown) {
    setShown(state);
  }

  if (shown === null) {
    return null;
  }

  return <OsdWindow state={shown} visible={state !== null} onHidden={hide} />;
}

function OsdWindow(props: { state: OsdState; visible: boolean; onHidden: () => void }) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const reveal = props.visible && isMapped;
  const { onHidden } = props;

  // If the OSD clears before the window maps, the revealer never runs a fade-out to call onHidden.
  useEffect(() => {
    if (!props.visible && !isMapped) {
      onHidden();
    }
  }, [props.visible, isMapped, onHidden]);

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
      <GtkRevealer
        transitionType={Gtk.RevealerTransitionType.CROSSFADE}
        transitionDuration={100}
        revealChild={reveal}
        onMap={() => setIsMapped(true)}
        // Only a finished fade-out hides the pill. A new change mid-fade turns it back around.
        onNotifyChildRevealed={(revealed, revealer) => {
          if (!revealed && !revealer.getRevealChild()) {
            props.onHidden();
          }
        }}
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
            // A new kind of level starts a new bar, so it snaps to its level rather than gliding.
            <OsdLevelBar
              key={props.state.kind ?? props.state.iconName}
              level={props.state.level}
              warning={props.state.warning ?? false}
            />
          )}
        </GtkBox>
      </GtkRevealer>
    </GtkWindow>
  );
}

/**
 * The OSD's level, which starts at its first level and glides to each one after it, picking up
 * from wherever it is when the level changes mid-glide. Adwaita jumps straight to the end when the
 * system turns animations off.
 */
function OsdLevelBar(props: { level: number; warning: boolean }) {
  // GtkProgressBar's fraction property only accepts 0..1; overamplified volume fills the bar.
  const level = Math.min(1, Math.max(0, props.level));
  // Only the animation moves the bar after its first level.
  const [initialLevel] = useState(level);
  const barRef = useRef<Gtk.ProgressBar | null>(null);
  const animationRef = useRef<Adw.TimedAnimation | null>(null);

  useEffect(() => {
    const bar = barRef.current;

    if (bar === null) {
      return;
    }

    if (animationRef.current === null) {
      // The bar starts at its first level, so there's nothing to glide to yet.
      if (bar.getFraction() === level) {
        return;
      }

      animationRef.current = Adw.TimedAnimation.new(
        bar,
        0,
        0,
        100,
        Adw.PropertyAnimationTarget.new(bar, "fraction"),
      );
    }

    animationRef.current.setValueFrom(bar.getFraction());
    animationRef.current.setValueTo(level);
    animationRef.current.play();
  }, [level]);

  useEffect(() => () => animationRef.current?.pause(), []);

  return (
    <GtkProgressBar
      ref={barRef}
      fraction={initialLevel}
      valign={Gtk.Align.CENTER}
      accessibleLabel="Level"
      cssClasses={cx(levelBar, props.warning && warningBar)}
    />
  );
}
