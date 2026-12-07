import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { GtkEventControllerKey, GtkRevealer, GtkWindow } from "@gtkx/jsx/gtk";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

const transparentWindow = css`
  background-color: transparent;
`;

/**
 * A fullscreen layer-shell overlay that takes the keyboard and fades its children in and out. Mount
 * it to show it, and keep it mounted with `visible` false to fade it out: `onHidden` runs once it's
 * gone, which is when to unmount it. Setting `visible` again mid-fade turns it back around.
 * `interactive` defaults to `visible` and can be turned off earlier (for a child that finishes its
 * own close animation before hiding the window) so keyboard focus and clicks go straight back to
 * the windows under it. `onClose` runs when the window is asked to close, which never closes it on
 * its own. Escape asks once it's let go, so the window under it never gets the key's release, and
 * with `closeOnFocusLoss`, so does losing keyboard focus (such as clicking another monitor).
 * `transitionDuration` sets the fade's length in milliseconds, 100 by default, so children that
 * animate in and out themselves can finish before it's gone.
 */
export function OverlayWindow(props: {
  namespace: string;
  visible: boolean;
  interactive?: boolean;
  onHidden: () => void;
  onClose: () => void;
  closeOnFocusLoss?: boolean;
  transitionDuration?: number;
  children: ReactNode;
}) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);
  // Whether Escape went down here, so a release left over from before it opened doesn't count.
  const escapeDown = useRef(false);
  const reveal = props.visible && isMapped;
  const interactive = props.interactive ?? props.visible;
  const { namespace, onHidden } = props;

  // If it closes before the window maps, the revealer never runs a fade-out to call onHidden.
  useEffect(() => {
    if (!props.visible && !isMapped) {
      onHidden();
    }
  }, [props.visible, isMapped, onHidden]);

  // While it closes, the keyboard goes straight back to the windows under it.
  useEffect(() => {
    if (windowRef.current !== null) {
      LayerShell.setKeyboardMode(
        windowRef.current,
        interactive ? LayerShell.KeyboardMode.EXCLUSIVE : LayerShell.KeyboardMode.NONE,
      );
    }
  }, [interactive]);

  // No output is set, so the compositor opens it on the focused monitor.
  const makeOverlaySurface = useCallback(
    (window: Gtk.Window | null) => {
      windowRef.current = window;

      if (window === null) {
        return;
      }

      if (!LayerShell.isLayerWindow(window)) {
        LayerShell.initForWindow(window);
        LayerShell.setNamespace(window, namespace);
        LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
        LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.EXCLUSIVE);
        LayerShell.setAnchor(window, LayerShell.Edge.TOP, true);
        LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, true);
        LayerShell.setAnchor(window, LayerShell.Edge.LEFT, true);
        LayerShell.setAnchor(window, LayerShell.Edge.RIGHT, true);
      }

      setIsLayerSurface(true);
    },
    [namespace],
  );

  return (
    <GtkWindow
      ref={makeOverlaySurface}
      visible={isLayerSurface}
      decorated={false}
      // Ignores clicks while it closes. Its surface still covers the screen until it's gone, so
      // they don't reach the windows under it for that moment, unlike the keyboard.
      canTarget={interactive}
      cssClasses={[transparentWindow]}
      onCloseRequest={() => {
        props.onClose();
        return true;
      }}
      onNotifyIsActive={(active) => {
        if (!active && props.closeOnFocusLoss === true && interactive) {
          props.onClose();
        }
      }}
      controllers={
        <GtkEventControllerKey
          // Ahead of the children, so an entry never takes Escape for itself.
          propagationPhase={Gtk.PropagationPhase.CAPTURE}
          onKeyPressed={(keyval) => {
            if (keyval !== Gdk.KEY_Escape) {
              return false;
            }

            escapeDown.current = true;
            return true;
          }}
          onKeyReleased={(keyval) => {
            if (keyval === Gdk.KEY_Escape && escapeDown.current) {
              escapeDown.current = false;
              props.onClose();
            }
          }}
        />
      }
    >
      <GtkRevealer
        transitionType={Gtk.RevealerTransitionType.CROSSFADE}
        transitionDuration={props.transitionDuration ?? 100}
        revealChild={reveal}
        onMap={() => setIsMapped(true)}
        // Only a finished fade-out hides it. Showing it again mid-fade turns it back around.
        onNotifyChildRevealed={(revealed, revealer) => {
          if (!revealed && !revealer.getRevealChild()) {
            props.onHidden();
          }
        }}
      >
        {props.children}
      </GtkRevealer>
    </GtkWindow>
  );
}
