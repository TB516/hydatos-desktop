import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import {
  GtkBox,
  GtkButton,
  GtkEventControllerKey,
  GtkLabel,
  GtkRevealer,
  GtkWindow,
} from "@gtkx/jsx/gtk";
import * as Atom from "effect/reactivity/Atom";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ConfirmablePowerAction,
  type PowerConfirmation,
  powerConfirmation,
  requestPowerAction,
  runPowerAction,
} from "../../state/power.ts";
import { theme } from "../theme.ts";

const dialogText = {
  restart: {
    title: "Restart",
    body: (seconds: string) => `The system will restart automatically in ${seconds}`,
  },
  "power-off": {
    title: "Power Off",
    body: (seconds: string) => `The system will power off automatically in ${seconds}`,
  },
  "log-out": {
    title: "Log Out",
    body: (seconds: string) => `You will be logged out automatically in ${seconds}`,
  },
} satisfies Record<ConfirmablePowerAction, { title: string; body: (seconds: string) => string }>;

const transparentWindow = css`
  background-color: transparent;
`;

const backdrop = css`
  background-color: rgba(0, 0, 0, 0.45);
`;

const card = css`
  padding: 24px;
  border-radius: 18px;
  border: 1px solid ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
`;

const heading = css`
  font-size: 1.25em;
  font-weight: bold;
`;

const body = css`
  color: alpha(${theme.cardFg}, 0.85);
`;

// GNOME's end-session buttons are both neutral, with no destructive red.
const dialogButton = css`
  min-height: 40px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);
  color: ${theme.cardFg};
  font-weight: bold;

  &:hover {
    background-color: ${theme.rowHoverBg};
  }
`;

/**
 * GNOME's end-session dialog, centered over every window with the screen dimmed behind it. It
 * counts down to restarting, powering off or logging out, which Cancel or Escape stops. It fades in
 * and out, and keeps showing the last countdown while it fades out.
 */
export function PowerDialog() {
  const confirmation = useAtomValue(powerConfirmation);
  const [shown, setShown] = useState(confirmation);
  const hide = useCallback(() => setShown(null), []);

  if (confirmation !== null && confirmation !== shown) {
    setShown(confirmation);
  }

  if (shown === null) {
    return null;
  }

  return <PowerDialogWindow confirmation={shown} visible={confirmation !== null} onHidden={hide} />;
}

function PowerDialogWindow(props: {
  confirmation: PowerConfirmation;
  visible: boolean;
  onHidden: () => void;
}) {
  const request = useAtomSet(requestPowerAction);
  const runPower = useAtomSet(runPowerAction);
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);
  const reveal = props.visible && isMapped;
  const { onHidden } = props;
  const { action, secondsLeft } = props.confirmation;
  const text = dialogText[action];

  // If the dialog closes before the window maps, the revealer never runs a fade-out to call onHidden.
  useEffect(() => {
    if (!props.visible && !isMapped) {
      onHidden();
    }
  }, [props.visible, isMapped, onHidden]);

  // While it fades out, the keyboard goes straight back to the windows under it.
  useEffect(() => {
    if (windowRef.current !== null) {
      LayerShell.setKeyboardMode(
        windowRef.current,
        props.visible ? LayerShell.KeyboardMode.EXCLUSIVE : LayerShell.KeyboardMode.NONE,
      );
    }
  }, [props.visible]);

  const makeOverlaySurface = useCallback((window: Gtk.Window | null) => {
    windowRef.current = window;

    if (window === null) {
      return;
    }

    if (!LayerShell.isLayerWindow(window)) {
      LayerShell.initForWindow(window);
      LayerShell.setNamespace(window, "hydatos-power-dialog");
      LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
      LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.EXCLUSIVE);
      LayerShell.setAnchor(window, LayerShell.Edge.TOP, true);
      LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, true);
      LayerShell.setAnchor(window, LayerShell.Edge.LEFT, true);
      LayerShell.setAnchor(window, LayerShell.Edge.RIGHT, true);
    }

    setIsLayerSurface(true);
  }, []);

  // GNOME focuses Cancel, so a stray Enter never ends the session.
  const focusCancel = useCallback((button: Gtk.Button | null) => {
    if (button !== null) {
      button.grabFocus();
    }
  }, []);

  const cancel = () => request(Atom.Reset);

  const confirm = () => {
    request(Atom.Reset);
    runPower(action);
  };

  return (
    <GtkWindow
      ref={makeOverlaySurface}
      visible={isLayerSurface}
      decorated={false}
      // Ignores clicks while it fades out. Its surface still covers the screen until it's gone, so
      // they don't reach the windows under it for that moment, unlike the keyboard.
      canTarget={props.visible}
      cssClasses={[transparentWindow]}
      onCloseRequest={() => {
        cancel();
        return true;
      }}
      controllers={
        <GtkEventControllerKey
          onKeyPressed={(keyval) => {
            if (keyval === Gdk.KEY_Escape) {
              cancel();
              return true;
            }

            return false;
          }}
        />
      }
    >
      <GtkRevealer
        transitionType={Gtk.RevealerTransitionType.CROSSFADE}
        transitionDuration={100}
        revealChild={reveal}
        onMap={() => setIsMapped(true)}
        // Only a finished fade-out hides the dialog. A new one mid-fade turns it back around.
        onNotifyChildRevealed={(revealed, revealer) => {
          if (!revealed && !revealer.getRevealChild()) {
            props.onHidden();
          }
        }}
      >
        <GtkBox cssClasses={[backdrop]}>
          <GtkBox
            orientation={Gtk.Orientation.VERTICAL}
            halign={Gtk.Align.CENTER}
            valign={Gtk.Align.CENTER}
            hexpand
            vexpand
            widthRequest={360}
            spacing={12}
            cssClasses={["hydatos-power-dialog", card]}
          >
            <GtkLabel label={text.title} cssClasses={[heading]} />
            <GtkLabel
              label={text.body(secondsText(secondsLeft))}
              wrap
              maxWidthChars={36}
              justify={Gtk.Justification.CENTER}
              cssClasses={[body]}
            />
            <GtkBox spacing={12} homogeneous marginTop={12}>
              <GtkButton
                ref={focusCancel}
                label="Cancel"
                cssClasses={[dialogButton]}
                onClicked={cancel}
              />
              <GtkButton label={text.title} cssClasses={[dialogButton]} onClicked={confirm} />
            </GtkBox>
          </GtkBox>
        </GtkBox>
      </GtkRevealer>
    </GtkWindow>
  );
}

function secondsText(seconds: number): string {
  if (seconds === 1) {
    return "1 second";
  }

  return `${seconds} seconds`;
}
