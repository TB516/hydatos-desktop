import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import {
  GtkBox,
  GtkButton,
  GtkCenterBox,
  GtkEventControllerKey,
  GtkGestureClick,
  GtkLabel,
  GtkPasswordEntry,
  GtkWindow,
} from "@gtkx/jsx/gtk";
import { DateTime } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useRef, useState } from "react";
import { currentTime, formatClockDate, formatClockTime } from "../../state/clock.ts";
import {
  assignLockWindow,
  lockAuthError,
  lockAuthPending,
  logindLockWatcher,
  sessionLockState,
  submitLockPassword,
} from "../../state/lock-screen.ts";
import { UserAvatar } from "../components/user-avatar.tsx";
import { theme } from "../theme.ts";

const lockSurface = css`
  background-color: ${theme.lockBg};
  color: ${theme.cardFg};
`;

const shieldClock = css`
  font-size: 4.5em;
  font-weight: 800;
  font-feature-settings: "tnum";
`;

const shieldDate = css`
  font-size: 1.3em;
  color: alpha(${theme.cardFg}, 0.8);
`;

const shieldHint = css`
  color: ${theme.dimFg};
`;

const topClock = css`
  font-weight: bold;
  font-feature-settings: "tnum";
  color: alpha(${theme.cardFg}, 0.85);
`;

const usernameLabel = css`
  font-size: 1.25em;
  font-weight: 700;
`;

const unlockEntry = css`
  min-height: 40px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid ${theme.cardBorder};
  background-color: alpha(${theme.cardFg}, 0.08);
  color: ${theme.cardFg};

  &:focus-within {
    border-color: var(--accent-bg-color);
    outline-color: alpha(var(--accent-bg-color), 0.35);
  }
`;

const submitButton = css`
  min-width: 40px;
  min-height: 40px;
  padding: 0;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.12);
  color: ${theme.cardFg};

  &:hover {
    background-color: ${theme.rowHoverBg};
  }
`;

const errorLabel = css`
  color: ${theme.errorFg};
`;

/** Wayland session-lock overlay across every monitor, with GNOME's shield → unlock flow. */
export function LockScreen() {
  useAtomMount(logindLockWatcher);
  const state = AsyncResult.getOrElse(useAtomValue(sessionLockState), () => ({
    locked: false,
    monitors: [],
  }));
  const fallbackIdsRef = useRef(new WeakMap<Gdk.Monitor, number>());
  const nextIdRef = useRef(0);

  if (!state.locked) {
    return null;
  }

  const keyForMonitor = (monitor: Gdk.Monitor) => {
    const connector = monitor.getConnector();

    if (connector !== null) {
      return connector;
    }

    let id = fallbackIdsRef.current.get(monitor);

    if (id === undefined) {
      id = nextIdRef.current++;
      fallbackIdsRef.current.set(monitor, id);
    }

    return `monitor-${id}`;
  };

  return (
    <>
      {state.monitors.map((monitor, index) => (
        <LockMonitorWindow key={keyForMonitor(monitor)} monitor={monitor} primary={index === 0} />
      ))}
    </>
  );
}

/**
 * The interactive shield → unlock view rendered inside each lock surface. Exported so component
 * tests can exercise the shield and password flow without requiring a session-lock compositor.
 */
export function LockScreenContent() {
  const timeResult = useAtomValue(currentTime);
  const error = useAtomValue(lockAuthError);
  const pending = useAtomValue(lockAuthPending);
  const setError = useAtomSet(lockAuthError);
  const submit = useAtomSet(submitLockPassword);

  const [mode, setMode] = useState<"shield" | "unlock">("shield");
  const [password, setPassword] = useState("");
  const username = GLib.getUserName();

  const focusPassword = useCallback((entry: Gtk.PasswordEntry | null) => {
    if (entry !== null) {
      entry.grabFocus();
      entry.setPosition(-1);
    }
  }, []);

  const revealUnlock = (initialChar = "") => {
    setError(null);
    setPassword(initialChar);
    setMode("unlock");
  };

  const returnToShield = () => {
    if (pending) {
      return;
    }

    setError(null);
    setPassword("");
    setMode("shield");
  };

  const handleSubmit = () => {
    if (pending || password.length === 0) {
      return;
    }

    submit(password);
    setPassword("");
  };

  const { clockLabel, dateLabel, topBarClockLabel } = formatLockClock(timeResult);

  return (
    <GtkBox
      orientation={Gtk.Orientation.VERTICAL}
      hexpand
      vexpand
      cssClasses={["hydatos-lock-screen", lockSurface]}
      controllers={[
        <GtkEventControllerKey
          key="keys"
          onKeyPressed={(keyval) => {
            if (mode === "unlock") {
              if (keyval === Gdk.KEY_Escape) {
                returnToShield();
                return true;
              }

              return false;
            }

            const typed = printableKey(keyval);

            if (typed !== null) {
              revealUnlock(typed);
              return true;
            }

            if (
              keyval === Gdk.KEY_Return ||
              keyval === Gdk.KEY_KP_Enter ||
              keyval === Gdk.KEY_space
            ) {
              revealUnlock();
              return true;
            }

            return false;
          }}
        />,
        <GtkGestureClick
          key="click"
          onPressed={() => {
            if (mode === "shield") {
              revealUnlock();
            }
          }}
        />,
      ]}
    >
      {mode === "shield" ? (
        <GtkBox
          orientation={Gtk.Orientation.VERTICAL}
          halign={Gtk.Align.CENTER}
          valign={Gtk.Align.CENTER}
          vexpand
          spacing={12}
        >
          <GtkLabel label={clockLabel} cssClasses={[shieldClock]} />
          <GtkLabel label={dateLabel} cssClasses={[shieldDate]} />
          <GtkLabel
            label="Press any key or click to unlock"
            marginTop={32}
            cssClasses={[shieldHint]}
          />
        </GtkBox>
      ) : (
        <GtkCenterBox
          orientation={Gtk.Orientation.VERTICAL}
          hexpand
          vexpand
          startWidget={
            topBarClockLabel.length > 0 ? (
              <GtkLabel
                label={topBarClockLabel}
                halign={Gtk.Align.CENTER}
                marginTop={16}
                cssClasses={[topClock]}
              />
            ) : undefined
          }
          centerWidget={
            <GtkBox
              orientation={Gtk.Orientation.VERTICAL}
              halign={Gtk.Align.CENTER}
              valign={Gtk.Align.CENTER}
              widthRequest={300}
              spacing={14}
            >
              <UserAvatar username={username} size="lg" />
              <GtkLabel label={username} halign={Gtk.Align.CENTER} cssClasses={[usernameLabel]} />
              <GtkBox spacing={8} valign={Gtk.Align.CENTER}>
                <GtkPasswordEntry
                  ref={focusPassword}
                  hexpand
                  text={password}
                  placeholderText="Password"
                  showPeekIcon
                  sensitive={!pending}
                  cssClasses={[unlockEntry]}
                  onChanged={(entry) => setPassword(entry.getText())}
                  onActivate={handleSubmit}
                />
                <GtkButton
                  iconName="go-next-symbolic"
                  accessibleLabel="Unlock"
                  tooltipText="Unlock"
                  cssClasses={[submitButton]}
                  sensitive={!pending && password.length > 0}
                  onClicked={handleSubmit}
                />
              </GtkBox>
              {error !== null && (
                <GtkLabel
                  label={error}
                  wrap
                  justify={Gtk.Justification.CENTER}
                  cssClasses={[errorLabel]}
                />
              )}
            </GtkBox>
          }
        />
      )}
    </GtkBox>
  );
}

function LockMonitorWindow(props: { monitor: Gdk.Monitor; primary: boolean }) {
  const assign = useAtomSet(assignLockWindow);
  const assignedRef = useRef(false);

  const attachLockSurface = useCallback(
    (window: Gtk.Window | null) => {
      if (window === null || assignedRef.current) {
        return;
      }

      assignedRef.current = true;
      assign({ window, monitor: props.monitor });
    },
    [assign, props.monitor],
  );

  return (
    <GtkWindow ref={attachLockSurface} decorated={false} cssClasses={[lockSurface]}>
      {props.primary ? (
        <LockScreenContent />
      ) : (
        <GtkBox hexpand vexpand cssClasses={["hydatos-lock-screen", lockSurface]} />
      )}
    </GtkWindow>
  );
}

function formatLockClock(timeResult: AsyncResult.AsyncResult<DateTime.Zoned, unknown>) {
  if (!AsyncResult.isSuccess(timeResult)) {
    return { clockLabel: "", dateLabel: "", topBarClockLabel: "" };
  }

  const clockLabel = formatClockTime(timeResult.value);

  return {
    clockLabel,
    dateLabel: DateTime.format(timeResult.value, {
      weekday: "long",
      month: "long",
      day: "numeric",
    }),
    topBarClockLabel: `${formatClockDate(timeResult.value)}\u2003${clockLabel}`,
  };
}

function printableKey(keyval: number): string | null {
  const codePoint = Gdk.keyvalToUnicode(keyval);

  // Exclude control characters (0x00–0x1F, 0x7F) and non-printable keys (0).
  if (codePoint < 0x20 || codePoint === 0x7f) {
    return null;
  }

  return String.fromCodePoint(codePoint);
}
