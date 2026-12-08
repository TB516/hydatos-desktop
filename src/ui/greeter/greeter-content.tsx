import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import {
  GtkBox,
  GtkButton,
  GtkCenterBox,
  GtkEntry,
  GtkEventControllerKey,
  GtkImage,
  GtkLabel,
  GtkMenuButton,
  GtkOverlay,
  GtkPasswordEntry,
} from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatDateAndTime } from "../../state/clock.ts";
import {
  beginLogin,
  cancelLogin,
  chosenSession,
  greeterError,
  greeterNotice,
  greeterPending,
  greeterPowerConfirmation,
  greeterResponse,
  greeterSessions,
  greeterStep,
  greeterTime,
  greeterUsers,
  runGreeterPowerAction,
  selectedSessionId,
  submitGreeterResponse,
} from "../../state/greeter.ts";
import type { AuthPrompt, GreeterStep, GreeterUser } from "../../state/greeter.ts";
import { BarDropdown, BarDropdownEdge, menuRow } from "../components/bar-dropdown.tsx";
import { dialogStyles } from "../components/dialog-window.tsx";
import { lockStyles, useShakeOnError } from "../components/lock-surface.tsx";
import { UserAvatar } from "../components/user-avatar.tsx";
import { theme } from "../theme.ts";

const PROMPT_WIDTH = 280;

// A 36px round icon button on the scrim, in light tinted glass so the blurred wallpaper's color
// shows through. `target` is the button node: `& > button` for a GtkMenuButton, which draws its own
// inner button (so the fill, states and focus ring go on that and stay round), or `&` for a GtkButton.
const glassCircle = (target: string) => css`
  ${target} {
    min-width: 36px;
    min-height: 36px;
    padding: 0;
    border-radius: 999px;
    border: 1px solid alpha(${theme.cardFg}, 0.14);
    background-color: alpha(${theme.cardFg}, 0.09);
    color: ${theme.cardFg};
    box-shadow: none;
  }

  ${target}:hover,
  ${target}:focus-visible {
    border-color: alpha(${theme.cardFg}, 0.24);
    background-color: alpha(${theme.cardFg}, 0.17);
  }

  ${target}:checked,
  ${target}:active {
    border-color: alpha(${theme.cardFg}, 0.24);
    background-color: alpha(${theme.cardFg}, 0.22);
  }
`;

const circleMenuButton = glassCircle("& > button");
const circleButton = glassCircle("&");

// A secondary pill button ("Not listed?"), matching the scrim's glass controls' height.
const actionPill = css`
  min-height: 36px;
  padding: 0 16px;
  border-radius: 999px;
  border: 1px solid alpha(${theme.cardFg}, 0.14);
  background-color: alpha(${theme.cardFg}, 0.09);
  color: alpha(${theme.cardFg}, 0.92);
  font-weight: 600;
  box-shadow: none;

  &:hover,
  &:focus-visible {
    border-color: alpha(${theme.cardFg}, 0.24);
    background-color: alpha(${theme.cardFg}, 0.17);
    color: ${theme.cardFg};
  }

  &:active {
    background-color: alpha(${theme.cardFg}, 0.22);
  }
`;

// Each account in the user picker sits in its own glass card on the scrim.
const userCard = css`
  min-height: 0;
  padding: 10px 14px;
  border-radius: ${theme.radiusCard};
  border: 1px solid alpha(${theme.cardFg}, 0.14);
  background-color: alpha(${theme.cardFg}, 0.1);
  color: ${theme.cardFg};
  font-weight: 600;
  box-shadow: none;

  &:hover,
  &:focus-visible {
    border-color: alpha(${theme.cardFg}, 0.24);
    background-color: alpha(${theme.cardFg}, 0.17);
  }

  &:active {
    background-color: alpha(${theme.cardFg}, 0.22);
  }
`;

const userChevron = css`
  opacity: 0.45;
`;

const noticeLabel = css`
  color: alpha(${theme.cardFg}, 0.85);
  text-shadow: 0 1px 3px alpha(${theme.barBg}, 0.6);
`;

const dialogBackdrop = css`
  background-color: rgba(0, 0, 0, 0.45);
`;

const powerText = {
  restart: { title: "Restart", body: "Restart the computer?" },
  "power-off": { title: "Power Off", body: "Power off the computer?" },
};

/**
 * The login screen's interactive part, on the active monitor: Switch user in the top left corner
 * during a login (or while typing a username with users to go back to), the date and time at the
 * top and the power menu in the top right corner, the user picker, username or greetd's prompt in
 * the middle, and the session picker in the bottom right corner when there's more than one
 * session. Its state lives in atoms, so it carries over when another monitor becomes the active
 * one.
 */
export function GreeterContent() {
  const step = useAtomValue(greeterStep);
  const users = AsyncResult.getOrElse(useAtomValue(greeterUsers), () => []);
  const pending = useAtomValue(greeterPending);
  const cancel = useAtomSet(cancelLogin);
  const setStep = useAtomSet(greeterStep);
  const setError = useAtomSet(greeterError);
  const confirmation = useAtomValue(greeterPowerConfirmation);
  const setConfirmation = useAtomSet(greeterPowerConfirmation);
  const isLeaving = step.step === "started";
  // Keep the last visible step on screen while the fade-to-black veil runs so the login card and
  // back button fade out smoothly instead of vanishing on the first frame.
  const [displayedStep, setDisplayedStep] = useState(step);

  if (!isLeaving && step !== displayedStep) {
    setDisplayedStep(step);
  }

  const goBack = () => {
    if (isLeaving) {
      return;
    }

    if (confirmation !== null) {
      setConfirmation(null);
      return;
    }

    if (step.step === "auth") {
      cancel();
      return;
    }

    if (step.step === "username" && !pending && users.length > 0) {
      setError(null);
      setStep({ step: "picker" });
    }
  };

  return (
    <GtkOverlay
      hexpand
      vexpand
      cssClasses={["hydatos-greeter", lockStyles.content]}
      controllers={
        <GtkEventControllerKey
          // Sees Escape before the entries do.
          propagationPhase={Gtk.PropagationPhase.CAPTURE}
          onKeyPressed={(keyval) => {
            if (keyval !== Gdk.KEY_Escape) {
              return false;
            }

            goBack();
            return true;
          }}
        />
      }
      overlay={
        confirmation === null ? undefined : (
          <PowerConfirmation
            key="power"
            action={confirmation}
            onCancel={() => setConfirmation(null)}
          />
        )
      }
    >
      <GtkCenterBox
        orientation={Gtk.Orientation.VERTICAL}
        hexpand
        vexpand
        // Under the dialog or fade-out veil, nothing takes the keyboard or clicks.
        canFocus={confirmation === null && !isLeaving}
        canTarget={confirmation === null && !isLeaving}
        startWidget={<TopBar step={displayedStep} onBack={goBack} />}
        centerWidget={<GreeterPrompt step={displayedStep} />}
        endWidget={<SessionPicker />}
      />
    </GtkOverlay>
  );
}

/** The top row. "Switch user" goes back like Escape, from a login or from typing a username. */
function TopBar(props: { step: GreeterStep; onBack: () => void }) {
  const time = useAtomValue(greeterTime);
  const { step } = props;
  const users = AsyncResult.getOrElse(useAtomValue(greeterUsers), () => []);
  const pending = useAtomValue(greeterPending);
  // Typing a username with no one listed has nowhere to go back to.
  const canGoBack =
    step.step === "auth" || (step.step === "username" && !pending && users.length > 0);

  return (
    <GtkCenterBox
      marginTop={12}
      marginStart={16}
      marginEnd={16}
      startWidget={
        canGoBack ? (
          <GtkButton
            iconName="go-previous-symbolic"
            tooltipText="Switch user"
            accessibleLabel="Switch user"
            cssClasses={[circleButton]}
            onClicked={props.onBack}
          />
        ) : undefined
      }
      centerWidget={
        <GtkLabel
          label={AsyncResult.isSuccess(time) ? formatDateAndTime(time.value) : ""}
          cssClasses={[lockStyles.topClock]}
        />
      }
      endWidget={<PowerMenu />}
    />
  );
}

function PowerMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const run = useAtomSet(runGreeterPowerAction);
  const confirm = useAtomSet(greeterPowerConfirmation);

  return (
    <GtkMenuButton
      iconName="system-shutdown-symbolic"
      tooltipText="Power"
      accessibleLabel="Power"
      hasFrame={false}
      halign={Gtk.Align.END}
      cssClasses={["hydatos-greeter-power", circleMenuButton]}
      active={isOpen}
      onNotifyActive={setIsOpen}
      popover={
        <BarDropdown size="menu" name="hydatos-greeter-power-menu" halign={Gtk.Align.END}>
          <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={180}>
            <MenuItem
              label="Suspend"
              onClicked={() => {
                setIsOpen(false);
                run("suspend");
              }}
            />
            <MenuItem
              label="Restart…"
              onClicked={() => {
                setIsOpen(false);
                confirm("restart");
              }}
            />
            <MenuItem
              label="Power Off…"
              onClicked={() => {
                setIsOpen(false);
                confirm("power-off");
              }}
            />
          </GtkBox>
        </BarDropdown>
      }
    />
  );
}

function MenuItem(props: { label: string; checked?: boolean; onClicked: () => void }) {
  return (
    <GtkButton cssClasses={["flat", menuRow]} onClicked={props.onClicked}>
      <GtkBox spacing={10}>
        <GtkLabel label={props.label} xalign={0} hexpand />
        {props.checked === true && <GtkImage iconName="object-select-symbolic" />}
      </GtkBox>
    </GtkButton>
  );
}

/** The session picker, a gear in the bottom right corner, only when there's a choice to make. */
function SessionPicker() {
  const sessions = AsyncResult.getOrElse(useAtomValue(greeterSessions), () => []);
  const chosen = useAtomValue(chosenSession);
  const select = useAtomSet(selectedSessionId);
  const [isOpen, setIsOpen] = useState(false);

  if (sessions.length < 2 || chosen === null) {
    return undefined;
  }

  return (
    <BarDropdownEdge.Provider value="bottom">
      <GtkMenuButton
        iconName="emblem-system-symbolic"
        direction={Gtk.ArrowType.UP}
        tooltipText={`Session: ${chosen.name}`}
        accessibleLabel="Session"
        hasFrame={false}
        halign={Gtk.Align.END}
        marginEnd={16}
        marginBottom={16}
        cssClasses={["hydatos-greeter-session", circleMenuButton]}
        active={isOpen}
        onNotifyActive={setIsOpen}
        popover={
          <BarDropdown size="menu" name="hydatos-greeter-session-menu" halign={Gtk.Align.END}>
            <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={200}>
              {sessions.map((session) => (
                <MenuItem
                  key={session.id}
                  label={session.name}
                  checked={session.id === chosen.id}
                  onClicked={() => {
                    setIsOpen(false);
                    select(session.id);
                  }}
                />
              ))}
            </GtkBox>
          </BarDropdown>
        }
      />
    </BarDropdownEdge.Provider>
  );
}

/** The middle of the screen, for where the login is. */
function GreeterPrompt(props: { step: GreeterStep }) {
  const { step } = props;
  const users = AsyncResult.getOrElse(useAtomValue(greeterUsers), () => []);

  return (
    <GtkBox
      orientation={Gtk.Orientation.VERTICAL}
      halign={Gtk.Align.CENTER}
      valign={Gtk.Align.CENTER}
      widthRequest={PROMPT_WIDTH}
      spacing={14}
    >
      {step.step === "picker" && <UserPicker users={users} />}
      {step.step === "username" && <UsernamePrompt />}
      {step.step === "auth" && (
        <AuthView
          username={step.username}
          user={users.find((user) => user.username === step.username)}
          prompt={step.prompt}
        />
      )}
    </GtkBox>
  );
}

/** The inline error, like a wrong password, right under what it's about. */
function ErrorText() {
  const error = useAtomValue(greeterError);

  if (error === null) {
    return null;
  }

  return (
    <GtkLabel
      label={error}
      wrap
      justify={Gtk.Justification.CENTER}
      cssClasses={[lockStyles.errorLabel]}
    />
  );
}

function UserPicker(props: { users: ReadonlyArray<GreeterUser> }) {
  const begin = useAtomSet(beginLogin);
  const setStep = useAtomSet(greeterStep);
  const setError = useAtomSet(greeterError);
  const focusFirst = useCallback((button: Gtk.Button | null) => {
    button?.grabFocus();
  }, []);

  return (
    <>
      <GtkBox
        orientation={Gtk.Orientation.VERTICAL}
        spacing={10}
        cssClasses={["hydatos-greeter-users"]}
      >
        {props.users.map((user, index) => (
          <GtkButton
            key={user.username}
            ref={index === 0 ? focusFirst : undefined}
            accessibleLabel={user.realName ?? user.username}
            cssClasses={[userCard]}
            onClicked={() => begin(user.username)}
          >
            <GtkBox spacing={12}>
              <UserAvatar
                username={user.username}
                name={user.realName ?? user.username}
                size="sm"
                iconPath={user.iconFile ?? undefined}
              />
              <GtkLabel label={user.realName ?? user.username} xalign={0} hexpand />
              <GtkImage iconName="go-next-symbolic" cssClasses={[userChevron]} />
            </GtkBox>
          </GtkButton>
        ))}
      </GtkBox>
      <ErrorText />
      <GtkButton
        label="Not listed?"
        halign={Gtk.Align.CENTER}
        cssClasses={[actionPill]}
        onClicked={() => {
          setError(null);
          setStep({ step: "username" });
        }}
      />
    </>
  );
}

function UsernamePrompt() {
  const begin = useAtomSet(beginLogin);
  const pending = useAtomValue(greeterPending);
  const [username, setUsername] = useState("");
  const focusEntry = useCallback((entry: Gtk.Entry | null) => {
    entry?.grabFocus();
  }, []);

  return (
    <>
      <GtkEntry
        ref={focusEntry}
        text={username}
        placeholderText="Username"
        sensitive={!pending}
        cssClasses={[lockStyles.unlockEntry]}
        onChanged={(entry) => setUsername(entry.getText())}
        onActivate={() => begin(username.trim())}
      />
      <ErrorText />
    </>
  );
}

function AuthView(props: {
  username: string;
  user: GreeterUser | undefined;
  prompt: AuthPrompt | null;
}) {
  const pending = useAtomValue(greeterPending);
  const notice = useAtomValue(greeterNotice);
  const shakeClasses = useShakeOnError(useAtomValue(greeterError));
  const response = useAtomValue(greeterResponse);
  const setResponse = useAtomSet(greeterResponse);
  const submit = useAtomSet(submitGreeterResponse);
  const entryRef = useRef<Gtk.Widget | null>(null);
  const name = props.user?.realName ?? props.username;
  const ready = props.prompt !== null && !pending;
  const placeholder = props.prompt === null ? "Password" : promptText(props.prompt.message);

  // Each new prompt, and greetd answering, gives the entry the keyboard, with the cursor at the end.
  useEffect(() => {
    const entry = entryRef.current;

    if (ready && entry !== null) {
      entry.grabFocus();

      if (entry instanceof Gtk.Entry || entry instanceof Gtk.PasswordEntry) {
        entry.setPosition(-1);
      }
    }
  }, [ready, props.prompt]);

  const handleSubmit = () => {
    if (ready) {
      submit();
    }
  };

  // The avatar pairs with the name, and the error and notice sit snugly under the entry they're
  // about, in a slot that keeps its height while empty, with room between the two groups.
  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={22}>
      <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={10}>
        <UserAvatar
          username={props.username}
          name={name}
          size="lg"
          iconPath={props.user?.iconFile ?? undefined}
        />
        <GtkLabel label={name} halign={Gtk.Align.CENTER} cssClasses={[lockStyles.usernameLabel]} />
      </GtkBox>
      <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={8}>
        {/* Enter submits, like GNOME's. */}
        {props.prompt?.kind === "visible" ? (
          <GtkEntry
            key="visible"
            ref={(entry: Gtk.Entry | null) => {
              entryRef.current = entry;
            }}
            text={response}
            placeholderText={placeholder}
            sensitive={ready}
            cssClasses={[lockStyles.unlockEntry, ...shakeClasses]}
            onChanged={(entry) => setResponse(entry.getText())}
            onActivate={handleSubmit}
          />
        ) : (
          <GtkPasswordEntry
            key="secret"
            ref={(entry: Gtk.PasswordEntry | null) => {
              entryRef.current = entry;
            }}
            text={response}
            placeholderText={placeholder}
            showPeekIcon
            sensitive={ready}
            cssClasses={[lockStyles.unlockEntry, ...shakeClasses]}
            onChanged={(entry) => setResponse(entry.getText())}
            onActivate={handleSubmit}
          />
        )}
        <GtkBox
          orientation={Gtk.Orientation.VERTICAL}
          spacing={8}
          cssClasses={[lockStyles.errorSlot]}
        >
          <ErrorText />
          {notice !== null && (
            <GtkLabel
              label={notice}
              wrap
              justify={Gtk.Justification.CENTER}
              cssClasses={[noticeLabel]}
            />
          )}
        </GtkBox>
      </GtkBox>
    </GtkBox>
  );
}

function PowerConfirmation(props: { action: "restart" | "power-off"; onCancel: () => void }) {
  const run = useAtomSet(runGreeterPowerAction);
  const text = powerText[props.action];
  // Like GNOME's end-session dialog, Cancel has the keyboard, so a stray Enter never powers off.
  const focusCancel = useCallback((button: Gtk.Button | null) => {
    button?.grabFocus();
  }, []);
  const buttonClasses = [dialogStyles.button, dialogStyles.neutralButton];

  return (
    <GtkBox hexpand vexpand cssClasses={[dialogBackdrop]}>
      <GtkBox
        orientation={Gtk.Orientation.VERTICAL}
        halign={Gtk.Align.CENTER}
        valign={Gtk.Align.CENTER}
        hexpand
        vexpand
        widthRequest={340}
        spacing={12}
        cssClasses={["hydatos-greeter-power-dialog", dialogStyles.card]}
      >
        <GtkLabel label={text.title} cssClasses={[dialogStyles.heading]} />
        <GtkLabel label={text.body} wrap cssClasses={[dialogStyles.message]} />
        <GtkBox spacing={12} homogeneous marginTop={12}>
          <GtkButton
            ref={focusCancel}
            label="Cancel"
            cssClasses={buttonClasses}
            onClicked={props.onCancel}
          />
          <GtkButton
            label={text.title}
            cssClasses={buttonClasses}
            onClicked={() => {
              props.onCancel();
              run(props.action);
            }}
          />
        </GtkBox>
      </GtkBox>
    </GtkBox>
  );
}

/** PAM's prompts end in a colon, which reads oddly as a placeholder. */
function promptText(message: string): string {
  const text = message.trim().replace(/:$/u, "").trim();

  return text === "" ? "Password" : text;
}
