import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import {
  GtkBox,
  GtkButton,
  GtkDropDown,
  GtkEventControllerKey,
  GtkLabel,
  GtkPasswordEntry,
  GtkRevealer,
  GtkWindow,
} from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelPolkitAuth,
  polkitAgent,
  type PolkitPrompt,
  polkitPrompt,
  submitPolkitAuth,
} from "../../state/polkit.ts";
import { UserAvatar, userDisplayName } from "../components/user-avatar.tsx";
import { theme } from "../theme.ts";

const transparentWindow = css`
  background-color: transparent;
`;

const backdrop = css`
  background-color: rgba(0, 0, 0, 0.45);
`;

const card = css`
  padding: 24px;
  border-radius: 20px;
  border: 1px solid ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
`;

const heading = css`
  font-size: 1.25em;
  font-weight: 800;
`;

const messageLabel = css`
  color: alpha(${theme.cardFg}, 0.85);
`;

const usernameLabel = css`
  font-size: 1.05em;
  font-weight: 700;
`;

const identityDropdown = css`
  & > button {
    min-height: 36px;
    border-radius: 12px;
    background-color: alpha(${theme.cardFg}, 0.08);
  }

  & > button:hover {
    background-color: ${theme.rowHoverBg};
  }
`;

const passwordEntry = css`
  min-height: 38px;
  padding: 0 6px;
  border-radius: 12px;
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
  border-radius: 12px;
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
 * Modal password prompt shown when Polkit requests user authentication. It fades in and out, and
 * keeps showing the last prompt while it fades out. A queued prompt replaces the one before it in
 * place, without closing.
 */
export function PolkitDialog() {
  useAtomMount(polkitAgent);
  const prompt = AsyncResult.getOrElse(useAtomValue(polkitPrompt), () => null);
  const [shown, setShown] = useState(prompt);
  const hide = useCallback(() => setShown(null), []);

  if (prompt !== null && prompt !== shown) {
    setShown(prompt);
  }

  if (shown === null) {
    return null;
  }

  return <PolkitWindow prompt={shown} visible={prompt !== null} onHidden={hide} />;
}

function PolkitWindow(props: { prompt: PolkitPrompt; visible: boolean; onHidden: () => void }) {
  const cancel = useAtomSet(cancelPolkitAuth);
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);
  const reveal = props.visible && isMapped;
  const { onHidden } = props;

  // If the prompt closes before the window maps, the revealer never runs a fade-out to call onHidden.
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
      LayerShell.setNamespace(window, "hydatos-polkit");
      LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
      LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.EXCLUSIVE);
      LayerShell.setAnchor(window, LayerShell.Edge.TOP, true);
      LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, true);
      LayerShell.setAnchor(window, LayerShell.Edge.LEFT, true);
      LayerShell.setAnchor(window, LayerShell.Edge.RIGHT, true);
    }

    setIsLayerSurface(true);
  }, []);

  const handleCancel = () => {
    cancel(props.prompt.cookie);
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
        handleCancel();
        return true;
      }}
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
      <GtkRevealer
        transitionType={Gtk.RevealerTransitionType.CROSSFADE}
        transitionDuration={100}
        revealChild={reveal}
        onMap={() => setIsMapped(true)}
        // Only a finished fade-out hides the dialog. A new prompt mid-fade turns it back around.
        onNotifyChildRevealed={(revealed, revealer) => {
          if (!revealed && !revealer.getRevealChild()) {
            props.onHidden();
          }
        }}
      >
        <GtkBox cssClasses={["hydatos-polkit-backdrop", backdrop]}>
          {/* Each prompt starts with an empty password and its first identity. */}
          <PolkitPromptCard
            key={props.prompt.cookie}
            prompt={props.prompt}
            onCancel={handleCancel}
          />
        </GtkBox>
      </GtkRevealer>
    </GtkWindow>
  );
}

function PolkitPromptCard(props: { prompt: PolkitPrompt; onCancel: () => void }) {
  const submit = useAtomSet(submitPolkitAuth);
  const [password, setPassword] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const selectedIdentity = props.prompt.identities[selectedIndex] ?? props.prompt.identities[0];

  const identityModel = useMemo(
    () => Gtk.StringList.new(props.prompt.identities.map((identity) => identity.name)),
    [props.prompt.identities],
  );

  const focusEntry = useCallback((entry: Gtk.PasswordEntry | null) => {
    if (entry !== null) {
      entry.grabFocus();
    }
  }, []);

  const handleSubmit = () => {
    if (selectedIdentity === undefined || props.prompt.authenticating || password.length === 0) {
      return;
    }

    submit({ cookie: props.prompt.cookie, uid: selectedIdentity.uid, password });
    setPassword("");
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
      cssClasses={["hydatos-polkit-dialog", card]}
    >
      <GtkLabel label="Authentication Required" cssClasses={[heading]} />
      <GtkLabel
        label={props.prompt.message}
        wrap
        maxWidthChars={34}
        justify={Gtk.Justification.CENTER}
        cssClasses={[messageLabel]}
      />

      {selectedIdentity !== undefined && (
        <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={8} marginTop={4} marginBottom={4}>
          <UserAvatar username={selectedIdentity.name} size="md" />
          {props.prompt.identities.length > 1 ? (
            <GtkDropDown
              model={identityModel}
              selected={selectedIndex}
              onNotifySelected={setSelectedIndex}
              sensitive={!props.prompt.authenticating}
              halign={Gtk.Align.CENTER}
              cssClasses={[identityDropdown]}
            />
          ) : (
            <GtkLabel
              label={userDisplayName(selectedIdentity.name)}
              halign={Gtk.Align.CENTER}
              cssClasses={[usernameLabel]}
            />
          )}
        </GtkBox>
      )}

      <GtkPasswordEntry
        ref={focusEntry}
        text={password}
        placeholderText="Password"
        showPeekIcon
        sensitive={!props.prompt.authenticating}
        cssClasses={[passwordEntry]}
        onChanged={(entry) => setPassword(entry.getText())}
        onActivate={handleSubmit}
      />

      {props.prompt.error !== null && (
        <GtkLabel
          label={props.prompt.error}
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
          label="Authenticate"
          cssClasses={["suggested-action", dialogButton]}
          sensitive={!props.prompt.authenticating && password.length > 0}
          onClicked={handleSubmit}
        />
      </GtkBox>
    </GtkBox>
  );
}
