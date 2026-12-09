import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkPasswordEntry } from "@gtkx/jsx/gtk";
import { useEffect, useRef, useState } from "react";
import {
  cancelWifiPasswordPrompt,
  submitWifiPassword,
  wifiPasswordPrompt,
} from "../../state/network.ts";
import type { WifiPasswordPrompt } from "../../state/network.ts";
import { DialogWindow, dialogStyles } from "../components/dialog-window.tsx";
import { useLastShown } from "../components/fade-revealer.tsx";
import { theme } from "../theme.ts";

const badge = css`
  min-width: 64px;
  min-height: 64px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.12);
`;

/**
 * Asks for the password to join a new personal Wi-Fi network, centered over every window with the
 * screen dimmed behind it, like GNOME's. A password that doesn't work shows why, for another try.
 * Cancel or Escape closes it, and stops connecting. It fades in and out, and keeps showing the last
 * network while it fades out.
 */
export function WifiPasswordDialog() {
  const { shown, visible, onHidden } = useLastShown(useAtomValue(wifiPasswordPrompt));

  if (shown === null) {
    return null;
  }

  return <WifiPasswordWindow prompt={shown} visible={visible} onHidden={onHidden} />;
}

function WifiPasswordWindow(props: {
  prompt: WifiPasswordPrompt;
  visible: boolean;
  onHidden: () => void;
}) {
  const cancel = useAtomSet(cancelWifiPasswordPrompt);
  const handleCancel = () => cancel();

  return (
    <DialogWindow
      name="hydatos-wifi-dialog"
      visible={props.visible}
      onHidden={props.onHidden}
      onCancel={handleCancel}
    >
      {/* Each network starts with an empty password. */}
      <WifiPasswordCard key={props.prompt.ssid} prompt={props.prompt} onCancel={handleCancel} />
    </DialogWindow>
  );
}

function WifiPasswordCard(props: { prompt: WifiPasswordPrompt; onCancel: () => void }) {
  const submit = useAtomSet(submitWifiPassword);
  const [password, setPassword] = useState("");
  const { ssid, connecting, error } = props.prompt;

  const entryRef = useRef<Gtk.PasswordEntry | null>(null);

  // Connecting takes the focus away from the entry, which takes it back for another try.
  useEffect(() => {
    if (!props.prompt.connecting) {
      entryRef.current?.grabFocus();
    }
  }, [props.prompt]);

  const handleSubmit = () => {
    if (connecting || password.length === 0) {
      return;
    }

    submit({ ssid, password });
  };

  return (
    <>
      <GtkImage
        iconName="network-wireless-symbolic"
        pixelSize={32}
        halign={Gtk.Align.CENTER}
        cssClasses={[badge]}
      />
      <GtkLabel label="Connect to Wi-Fi" cssClasses={[dialogStyles.heading]} />
      <GtkLabel
        label={`Enter password for ${ssid}`}
        wrap
        maxWidthChars={34}
        justify={Gtk.Justification.CENTER}
        cssClasses={[dialogStyles.message]}
      />

      <GtkPasswordEntry
        ref={entryRef}
        text={password}
        placeholderText="Password"
        showPeekIcon
        sensitive={!connecting}
        marginTop={4}
        cssClasses={[dialogStyles.passwordEntry]}
        onChanged={(entry) => setPassword(entry.getText())}
        onActivate={handleSubmit}
      />

      {error !== null && (
        <GtkLabel
          label={error}
          wrap
          maxWidthChars={34}
          justify={Gtk.Justification.CENTER}
          cssClasses={[dialogStyles.error]}
        />
      )}

      <GtkBox spacing={10} homogeneous marginTop={4}>
        <GtkButton
          label="Cancel"
          cssClasses={[dialogStyles.button, dialogStyles.neutralButton]}
          onClicked={props.onCancel}
        />
        <GtkButton
          label={connecting ? "Connecting…" : "Connect"}
          cssClasses={["suggested-action", dialogStyles.button]}
          sensitive={!connecting && password.length > 0}
          onClicked={handleSubmit}
        />
      </GtkBox>
    </>
  );
}
