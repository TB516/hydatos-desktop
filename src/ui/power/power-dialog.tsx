import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkLabel } from "@gtkx/jsx/gtk";
import * as Atom from "effect/reactivity/Atom";
import { useCallback } from "react";
import { powerConfirmation, requestPowerAction, runPowerAction } from "../../state/power.ts";
import type { ConfirmablePowerAction, PowerConfirmation } from "../../state/power.ts";
import { DialogWindow, dialogStyles } from "../components/dialog-window.tsx";
import { useLastShown } from "../components/fade-revealer.tsx";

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

const body = css`
  padding: 0 24px;
  font-feature-settings: "tnum";
`;

/**
 * GNOME's end-session dialog, centered over every window with the screen dimmed behind it. It
 * counts down to restarting, powering off or logging out, which Cancel or Escape stops. It fades in
 * and out, and keeps showing the last countdown while it fades out.
 */
export function PowerDialog() {
  const { shown, visible, onHidden } = useLastShown(useAtomValue(powerConfirmation));

  if (shown === null) {
    return null;
  }

  return <PowerDialogWindow confirmation={shown} visible={visible} onHidden={onHidden} />;
}

function PowerDialogWindow(props: {
  confirmation: PowerConfirmation;
  visible: boolean;
  onHidden: () => void;
}) {
  const request = useAtomSet(requestPowerAction);
  const runPower = useAtomSet(runPowerAction);
  const { action, secondsLeft } = props.confirmation;
  const text = dialogText[action];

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

  // GNOME's end-session buttons are both neutral, with no destructive red.
  const buttonClasses = [dialogStyles.button, dialogStyles.neutralButton];

  return (
    <DialogWindow
      name="hydatos-power-dialog"
      visible={props.visible}
      onHidden={props.onHidden}
      onCancel={cancel}
      width={360}
    >
      <GtkLabel label={text.title} cssClasses={[dialogStyles.heading]} />
      <GtkLabel
        label={text.body(secondsText(secondsLeft))}
        wrap
        maxWidthChars={1}
        justify={Gtk.Justification.CENTER}
        cssClasses={[dialogStyles.message, body]}
      />
      <GtkBox spacing={12} homogeneous marginTop={12}>
        <GtkButton ref={focusCancel} label="Cancel" cssClasses={buttonClasses} onClicked={cancel} />
        <GtkButton label={text.title} cssClasses={buttonClasses} onClicked={confirm} />
      </GtkBox>
    </DialogWindow>
  );
}

function secondsText(seconds: number): string {
  if (seconds === 1) {
    return "1 second";
  }

  return `${seconds} seconds`;
}
