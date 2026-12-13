import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkDropDown, GtkLabel, GtkPasswordEntry } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  cancelPolkitAuth,
  polkitAgent,
  polkitPrompt,
  submitPolkitAuth,
} from "../../state/polkit.ts";
import type { PolkitPrompt } from "../../state/polkit.ts";
import { DialogWindow, dialogStyles } from "../components/dialog-window.tsx";
import { useLastShown } from "../components/fade-revealer.tsx";
import { UserAvatar, userDisplayName } from "../components/user-avatar.tsx";
import { theme } from "../theme.ts";

const usernameLabel = css`
  font-size: 1.05em;
  font-weight: 700;
`;

const identityDropdown = css`
  & > button {
    min-height: 36px;
    border-radius: ${theme.radiusRow};
    background-color: alpha(${theme.cardFg}, 0.08);
  }

  & > button:hover {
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
  const { shown, visible, onHidden } = useLastShown(prompt);

  if (shown === null) {
    return null;
  }

  return <PolkitWindow prompt={shown} visible={visible} onHidden={onHidden} />;
}

function PolkitWindow(props: { prompt: PolkitPrompt; visible: boolean; onHidden: () => void }) {
  const cancel = useAtomSet(cancelPolkitAuth);

  const handleCancel = () => {
    cancel(props.prompt.cookie);
  };

  return (
    <DialogWindow
      name="hydatos-polkit-dialog"
      visible={props.visible}
      onHidden={props.onHidden}
      onCancel={handleCancel}
    >
      {/* Each prompt starts with an empty password and its first identity. */}
      <PolkitPromptCard key={props.prompt.cookie} prompt={props.prompt} onCancel={handleCancel} />
    </DialogWindow>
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

  const entryRef = useRef<Gtk.PasswordEntry | null>(null);

  // Focus on mount and restore focus after a failed attempt, since making the entry insensitive
  // while authenticating ejects GTK focus from it.
  useEffect(() => {
    if (!props.prompt.authenticating) {
      entryRef.current?.grabFocus();
    }
  }, [props.prompt.authenticating]);

  const handleSubmit = () => {
    if (selectedIdentity === undefined || props.prompt.authenticating || password.length === 0) {
      return;
    }

    submit({ cookie: props.prompt.cookie, uid: selectedIdentity.uid, password });
    setPassword("");
  };

  return (
    <>
      <GtkLabel label="Authentication Required" cssClasses={[dialogStyles.heading]} />
      <GtkLabel
        label={props.prompt.message}
        wrap
        maxWidthChars={34}
        justify={Gtk.Justification.CENTER}
        cssClasses={[dialogStyles.message]}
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
        ref={entryRef}
        text={password}
        placeholderText="Password"
        showPeekIcon
        sensitive={!props.prompt.authenticating}
        cssClasses={[dialogStyles.passwordEntry]}
        onChanged={(entry) => setPassword(entry.getText())}
        onActivate={handleSubmit}
      />

      {props.prompt.error !== null && (
        <GtkLabel
          label={props.prompt.error}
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
          label="Authenticate"
          cssClasses={["suggested-action", dialogStyles.button]}
          sensitive={!props.prompt.authenticating && password.length > 0}
          onClicked={handleSubmit}
        />
      </GtkBox>
    </>
  );
}
