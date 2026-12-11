import { useAtomSet, useAtomValue } from "@effect/atom-react";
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
} from "@gtkx/jsx/gtk";
import { AdwClamp } from "@gtkx/jsx/adw";
import { DateTime } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef } from "react";
import { currentTime, formatClockTime, formatDateAndTime } from "../../state/clock.ts";
import {
  lockAuthError,
  lockAuthPending,
  lockPassword,
  lockScreenMode,
  lockUnlocking,
  submitLockPassword,
} from "../../state/lock-screen.ts";
import { LockTopBar, lockStyles, useShakeOnError } from "../components/lock-surface.tsx";
import { UserAvatar, userDisplayName } from "../components/user-avatar.tsx";
import { textShadowColor, theme } from "../theme.ts";

const shieldClock = css`
  font-size: 4.5em;
  font-weight: 800;
  font-feature-settings: "tnum";
  text-shadow: 0 1px 4px alpha(${textShadowColor}, 0.55);
`;

const shieldDate = css`
  font-size: 1.3em;
  color: alpha(${theme.cardFg}, 0.85);
  text-shadow: 0 1px 3px alpha(${textShadowColor}, 0.55);
`;

const shieldHint = css`
  color: alpha(${theme.cardFg}, 0.78);
  text-shadow: 0 1px 3px alpha(${textShadowColor}, 0.6);
`;

// Held with a key, these make it a shortcut rather than typing, like a compositor binding, which
// leaves the shield up.
const shortcutModifiers =
  Gdk.ModifierType.CONTROL_MASK |
  Gdk.ModifierType.ALT_MASK |
  Gdk.ModifierType.SUPER_MASK |
  Gdk.ModifierType.META_MASK;

// Keys that leave the shield up on their own: Escape, and the volume, brightness and media keys,
// which only change the volume, brightness or playback. The compositor may run some of them
// itself while locked, but any it doesn't bind that way still reach the lock surface. Bare
// modifiers are `isModifierKey`.
const nonWakingKeys = new Set<number>([
  Gdk.KEY_Escape,
  Gdk.KEY_AudioLowerVolume,
  Gdk.KEY_AudioRaiseVolume,
  Gdk.KEY_AudioMute,
  Gdk.KEY_AudioMicMute,
  Gdk.KEY_AudioPlay,
  Gdk.KEY_AudioPause,
  Gdk.KEY_AudioStop,
  Gdk.KEY_AudioPrev,
  Gdk.KEY_AudioNext,
  Gdk.KEY_AudioRewind,
  Gdk.KEY_AudioForward,
  Gdk.KEY_AudioMedia,
  Gdk.KEY_AudioRecord,
  Gdk.KEY_AudioRandomPlay,
  Gdk.KEY_AudioRepeat,
  Gdk.KEY_AudioCycleTrack,
  Gdk.KEY_MonBrightnessUp,
  Gdk.KEY_MonBrightnessDown,
  Gdk.KEY_MonBrightnessCycle,
  Gdk.KEY_KbdBrightnessUp,
  Gdk.KEY_KbdBrightnessDown,
  Gdk.KEY_KbdLightOnOff,
]);

/**
 * The interactive shield → unlock view, shown on the active monitor's lock surface. Its mode and
 * password live in atoms, so they carry over when another monitor becomes the active one.
 * Component tests render it on its own, to exercise the shield and password flow without a
 * session-lock compositor.
 */
export function LockScreenContent() {
  const timeResult = useAtomValue(currentTime);
  const error = useAtomValue(lockAuthError);
  const pending = useAtomValue(lockAuthPending);
  // Once the password checks out, the prompt stays as it is, dimmed, while the lock fades out.
  const unlocking = useAtomValue(lockUnlocking);
  const busy = pending || unlocking;
  const setError = useAtomSet(lockAuthError);
  const submit = useAtomSet(submitLockPassword);
  const shakeClasses = useShakeOnError(error);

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
  const clearPrompt = useCallback(() => {
    setError(null);
    setPassword("");

    const delegate = entryRef.current?.getDelegate();

    if (delegate instanceof Gtk.Text) {
      delegate.setVisibility(false);
    }
  }, [setError, setPassword]);

  // Key presses only reach a widget that has focus or holds it, and the shield shows only labels,
  // so the surface takes focus itself whenever the shield shows, including after Escape. Opening the
  // prompt focuses the entry here, with the cursor at the end, and so does a failed attempt, since
  // the entry loses focus while it's insensitive.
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

    if (!busy && entry !== null) {
      entry.grabFocus();
      entry.setPosition(-1);
    }
  }, [mode, busy, clearPrompt]);

  const revealUnlock = () => {
    clearPrompt();
    setMode("unlock");
  };

  const returnToShield = () => {
    if (!busy) {
      setMode("shield");
    }
  };

  const handleSubmit = () => {
    if (busy || password.length === 0) {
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
      cssClasses={["hydatos-lock-screen", lockStyles.content]}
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

            if (isModifierKey(keyval) || nonWakingKeys.has(keyval)) {
              return false;
            }

            // The key only wakes the shield, so the prompt opens empty.
            revealUnlock();
            return true;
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
              <LockTopBar
                center={<GtkLabel label={topBarClockLabel} cssClasses={[lockStyles.topClock]} />}
              />
            }
            // Clamped like the greeter's prompt, so a long error wraps instead of widening it.
            centerWidget={
              <AdwClamp maximumSize={280} tighteningThreshold={280} valign={Gtk.Align.CENTER}>
                <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={280} spacing={22}>
                  <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={10}>
                    <UserAvatar username={username} size="lg" />
                    <GtkLabel
                      label={userDisplayName(username)}
                      halign={Gtk.Align.CENTER}
                      cssClasses={[lockStyles.usernameLabel]}
                    />
                  </GtkBox>
                  <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={8}>
                    {/* Enter submits, like GNOME's. */}
                    <GtkPasswordEntry
                      ref={entryRef}
                      text={password}
                      placeholderText="Password"
                      showPeekIcon
                      sensitive={!busy}
                      cssClasses={[lockStyles.unlockEntry, ...shakeClasses]}
                      onChanged={(entry) => setPassword(entry.getText())}
                      onActivate={handleSubmit}
                    />
                    <GtkBox
                      orientation={Gtk.Orientation.VERTICAL}
                      cssClasses={[lockStyles.errorSlot]}
                    >
                      {error !== null && (
                        <GtkLabel
                          label={error}
                          wrap
                          justify={Gtk.Justification.CENTER}
                          cssClasses={[lockStyles.errorLabel]}
                        />
                      )}
                    </GtkBox>
                  </GtkBox>
                </GtkBox>
              </AdwClamp>
            }
          />
        </GtkStackPage>
      </GtkStack>
    </GtkBox>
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
    topBarClockLabel: formatDateAndTime(timeResult.value),
  };
}

/**
 * Whether `keyval` is a modifier or lock key on its own: Shift, Ctrl, Caps Lock, Alt, Super and
 * the rest of X11's modifier block, AltGr and the other ISO level and group shifts, Num Lock and
 * Scroll Lock.
 */
function isModifierKey(keyval: number): boolean {
  return (
    (keyval >= Gdk.KEY_Shift_L && keyval <= Gdk.KEY_Hyper_R) ||
    (keyval >= Gdk.KEY_ISO_Lock && keyval <= Gdk.KEY_ISO_Level5_Lock) ||
    keyval === Gdk.KEY_Mode_switch ||
    keyval === Gdk.KEY_Num_Lock ||
    keyval === Gdk.KEY_Scroll_Lock
  );
}
