import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import {
  GtkBox,
  GtkButton,
  GtkEventControllerKey,
  GtkImage,
  GtkLabel,
  GtkPasswordEntry,
} from "@gtkx/jsx/gtk";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelWifiPasswordPrompt,
  submitWifiPassword,
  type WifiPasswordPrompt,
  wifiPasswordPrompt,
} from "../../state/network.ts";
import { OverlayWindow } from "../components/overlay-window.tsx";
import { theme } from "../theme.ts";

const backdrop = css`
  background-color: rgba(0, 0, 0, 0.45);
`;

const card = css`
  padding: 24px;
  border-radius: ${theme.radiusCard};
  border: 1px solid ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
`;

const badge = css`
  min-width: 64px;
  min-height: 64px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.12);
`;

const heading = css`
  font-size: 1.25em;
  font-weight: 800;
`;

const messageLabel = css`
  color: alpha(${theme.cardFg}, 0.85);
`;

const passwordEntry = css`
  min-height: 38px;
  padding: 0 6px;
  border-radius: ${theme.radiusRow};
  border: 1px solid ${theme.cardBorder};
  background-color: alpha(${theme.cardFg}, 0.08);
  color: ${theme.cardFg};

  &:focus-within {
    border-color: var(--accent-bg-color);
    outline-color: alpha(var(--accent-bg-color), 0.35);
  }
`;

const errorLabel = css`
  color: ${theme.errorFg};
`;

const dialogButton = css`
  min-height: 38px;
  border-radius: ${theme.radiusRow};
  font-weight: bold;
`;

const cancelButton = css`
  background-color: alpha(${theme.cardFg}, 0.1);
  color: ${theme.cardFg};

  &:hover {
    background-color: ${theme.rowHoverBg};
  }
`;

/**
 * Asks for the password to join a new personal Wi-Fi network, centered over every window with the
 * screen dimmed behind it, like GNOME's. A password that doesn't work shows why, for another try.
 * Cancel or Escape closes it, and stops connecting. It fades in and out, and keeps showing the last
 * network while it fades out.
 */
export function WifiPasswordDialog() {
  const prompt = useAtomValue(wifiPasswordPrompt);
  const [shown, setShown] = useState(prompt);
  const hide = useCallback(() => setShown(null), []);

  if (prompt !== null && prompt !== shown) {
    setShown(prompt);
  }

  if (shown === null) {
    return null;
  }

  return <WifiPasswordWindow prompt={shown} visible={prompt !== null} onHidden={hide} />;
}

function WifiPasswordWindow(props: {
  prompt: WifiPasswordPrompt;
  visible: boolean;
  onHidden: () => void;
}) {
  const cancel = useAtomSet(cancelWifiPasswordPrompt);
  const handleCancel = () => cancel();

  return (
    <OverlayWindow
      namespace="hydatos-wifi-dialog"
      visible={props.visible}
      onHidden={props.onHidden}
      onClose={handleCancel}
      controllers={
        <GtkEventControllerKey
          onKeyPressed={(keyval) => {
            if (keyval === Gdk.KEY_Escape) {
              handleCancel();
              return true;
            }

            return false;
          }}
        />
      }
    >
      <GtkBox cssClasses={[backdrop]}>
        {/* Each network starts with an empty password. */}
        <WifiPasswordCard key={props.prompt.ssid} prompt={props.prompt} onCancel={handleCancel} />
      </GtkBox>
    </OverlayWindow>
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
    <GtkBox
      orientation={Gtk.Orientation.VERTICAL}
      halign={Gtk.Align.CENTER}
      valign={Gtk.Align.CENTER}
      hexpand
      vexpand
      widthRequest={340}
      spacing={12}
      cssClasses={["hydatos-wifi-dialog", card]}
    >
      <GtkImage
        iconName="network-wireless-symbolic"
        pixelSize={32}
        halign={Gtk.Align.CENTER}
        cssClasses={[badge]}
      />
      <GtkLabel label="Connect to Wi-Fi" cssClasses={[heading]} />
      <GtkLabel
        label={`Enter password for ${ssid}`}
        wrap
        maxWidthChars={34}
        justify={Gtk.Justification.CENTER}
        cssClasses={[messageLabel]}
      />

      <GtkPasswordEntry
        ref={entryRef}
        text={password}
        placeholderText="Password"
        showPeekIcon
        sensitive={!connecting}
        marginTop={4}
        cssClasses={[passwordEntry]}
        onChanged={(entry) => setPassword(entry.getText())}
        onActivate={handleSubmit}
      />

      {error !== null && (
        <GtkLabel
          label={error}
          wrap
          maxWidthChars={34}
          justify={Gtk.Justification.CENTER}
          cssClasses={[errorLabel]}
        />
      )}

      <GtkBox spacing={10} homogeneous marginTop={4}>
        <GtkButton
          label="Cancel"
          cssClasses={[dialogButton, cancelButton]}
          onClicked={props.onCancel}
        />
        <GtkButton
          label={connecting ? "Connecting…" : "Connect"}
          cssClasses={["suggested-action", dialogButton]}
          sensitive={!connecting && password.length > 0}
          onClicked={handleSubmit}
        />
      </GtkBox>
    </GtkBox>
  );
}
