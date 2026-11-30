import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import {
  GtkBox,
  GtkCenterBox,
  GtkEventControllerKey,
  GtkGestureClick,
  GtkLabel,
  GtkPasswordEntry,
  GtkStack,
  GtkStackPage,
  GtkWindow,
} from "@gtkx/jsx/gtk";
import { DateTime } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef } from "react";
import { currentTime, formatClockDate, formatClockTime } from "../../state/clock.ts";
import {
  assignLockWindow,
  lockAuthError,
  lockAuthPending,
  lockPassword,
  lockScreenMode,
  logindLockWatcher,
  sessionLockState,
  submitLockPassword,
} from "../../state/lock-screen.ts";
import { UserAvatar, userDisplayName } from "../components/user-avatar.tsx";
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

const errorLabel = css`
  color: ${theme.errorFg};
`;

// Held with a key, these make it a shortcut rather than typing, like a compositor binding, which
// leaves the shield up.
const shortcutModifiers =
  Gdk.ModifierType.CONTROL_MASK |
  Gdk.ModifierType.ALT_MASK |
  Gdk.ModifierType.SUPER_MASK |
  Gdk.ModifierType.META_MASK;

/** Wayland session-lock overlay across every monitor, with GNOME's shield → unlock flow. */
export function LockScreen() {
  useAtomMount(logindLockWatcher);
  // Kept mounted, so setting it from a window's ref runs straight away. An unmounted fn atom only
  // runs once something mounts it, and then only for the last value set.
  useAtomMount(assignLockWindow);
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
      {state.monitors.map((monitor) => (
        <LockMonitorWindow key={keyForMonitor(monitor)} monitor={monitor} />
      ))}
    </>
  );
}

/**
 * The interactive shield → unlock view rendered inside each lock surface. Every monitor shows one,
 * sharing its mode and password, so whichever surface the compositor focuses wakes them all.
 * Exported so component tests can exercise the shield and password flow without requiring a
 * session-lock compositor.
 */
export function LockScreenContent() {
  const timeResult = useAtomValue(currentTime);
  const error = useAtomValue(lockAuthError);
  const pending = useAtomValue(lockAuthPending);
  const setError = useAtomSet(lockAuthError);
  const submit = useAtomSet(submitLockPassword);

  const mode = useAtomValue(lockScreenMode);
  const setMode = useAtomSet(lockScreenMode);
  const password = useAtomValue(lockPassword);
  const setPassword = useAtomSet(lockPassword);
  const username = GLib.getUserName();
  const surfaceRef = useRef<Gtk.Box | null>(null);
  const stackRef = useRef<Gtk.Stack | null>(null);
  const entryRef = useRef<Gtk.PasswordEntry | null>(null);

  // The prompt stays mounted under the shield, so it's emptied between unlock attempts, including
  // its peek toggle. Escape leaves it as it was while it slides away, and empties it once it's gone.
  const clearPrompt = () => {
    setError(null);
    setPassword("");

    const delegate = entryRef.current?.getDelegate();

    if (delegate instanceof Gtk.Text) {
      delegate.setVisibility(false);
    }
  };

  // Key presses only reach a widget that has focus or holds it, and the shield shows only labels,
  // so the surface takes focus itself whenever the shield shows, including after Escape. Opening the
  // prompt focuses the entry here, with the cursor at the end.
  useEffect(() => {
    if (mode === "shield") {
      // With animations off, the stack switches pages without a transition to wait for.
      if (stackRef.current?.getTransitionRunning() !== true) {
        clearPrompt();
      }

      surfaceRef.current?.grabFocus();
      return;
    }

    const entry = entryRef.current;

    if (entry !== null) {
      entry.grabFocus();
      entry.setPosition(-1);
    }
  }, [mode]);

  // Typing on another monitor resets this entry's text, which puts its cursor at the start. Keep it
  // at the end, so focus moving here mid-password carries on typing after what's there. The entry
  // focuses its inner text, so that's what knows whether it has the keyboard.
  useEffect(() => {
    const entry = entryRef.current;

    if (entry !== null && entry.getDelegate()?.hasFocus() !== true) {
      entry.setPosition(-1);
    }
  }, [password]);

  const revealUnlock = () => {
    clearPrompt();
    setMode("unlock");
  };

  const returnToShield = () => {
    if (!pending) {
      setMode("shield");
    }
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
      ref={surfaceRef}
      orientation={Gtk.Orientation.VERTICAL}
      hexpand
      vexpand
      // Only the shield needs the surface to hold focus; in the prompt, Tab skips it.
      focusable={mode === "shield"}
      cssClasses={["hydatos-lock-screen", lockSurface]}
      controllers={[
        <GtkEventControllerKey
          key="keys"
          // Sees Escape before the password entry does.
          propagationPhase={Gtk.PropagationPhase.CAPTURE}
          onKeyPressed={(keyval, _keycode, state) => {
            if (mode === "unlock") {
              if (keyval === Gdk.KEY_Escape) {
                returnToShield();
                return true;
              }

              return false;
            }

            if ((state & shortcutModifiers) !== 0) {
              return false;
            }

            // The key only wakes the shield, so the prompt opens empty. Space is printable.
            if (isPrintable(keyval) || keyval === Gdk.KEY_Return || keyval === Gdk.KEY_KP_Enter) {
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
      {/* Both pages stay mounted, so the prompt slides up over the shield and back down. */}
      <GtkStack
        ref={stackRef}
        visibleChildName={mode}
        transitionType={Gtk.StackTransitionType.SLIDE_UP_DOWN}
        transitionDuration={300}
        hexpand
        vexpand
        onNotifyTransitionRunning={(running, stack) => {
          if (!running && stack.getVisibleChildName() === "shield") {
            clearPrompt();
          }
        }}
      >
        <GtkStackPage name="shield">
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
        </GtkStackPage>
        <GtkStackPage name="unlock">
          <GtkCenterBox
            orientation={Gtk.Orientation.VERTICAL}
            hexpand
            vexpand
            // The hidden page is unmapped, but both show while sliding, so Tab can't reach the
            // prompt from the shield.
            canFocus={mode === "unlock"}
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
                widthRequest={280}
                spacing={14}
              >
                <UserAvatar username={username} size="lg" />
                <GtkLabel
                  label={userDisplayName(username)}
                  halign={Gtk.Align.CENTER}
                  cssClasses={[usernameLabel]}
                />
                {/* Enter submits, like GNOME's. */}
                <GtkPasswordEntry
                  ref={entryRef}
                  text={password}
                  placeholderText="Password"
                  showPeekIcon
                  sensitive={!pending}
                  cssClasses={[unlockEntry]}
                  onChanged={(entry) => setPassword(entry.getText())}
                  onActivate={handleSubmit}
                />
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
        </GtkStackPage>
      </GtkStack>
    </GtkBox>
  );
}

function LockMonitorWindow(props: { monitor: Gdk.Monitor }) {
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

  // gtk4-session-lock presents the window itself when it's assigned, and needs it unrealized
  // then. `visible={false}` keeps GTKX from presenting it first as an ordinary window, which the
  // compositor refuses while locked. The library shows it from then on.
  return (
    <GtkWindow ref={attachLockSurface} visible={false} decorated={false} cssClasses={[lockSurface]}>
      <LockScreenContent />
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

function isPrintable(keyval: number): boolean {
  const codePoint = Gdk.keyvalToUnicode(keyval);

  // Exclude control characters (0x00–0x1F, 0x7F) and non-printable keys (0).
  return codePoint >= 0x20 && codePoint !== 0x7f;
}
