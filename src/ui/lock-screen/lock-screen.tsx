import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkWindow } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  assignLockWindow,
  finishUnlock,
  lockUnlocking,
  logindLockWatcher,
  sessionLockState,
} from "../../state/lock-screen.ts";
import { shellSettings } from "../../state/settings.ts";
import { lockWallpaper } from "../../state/wallpaper.ts";
import { monitorActivationControllers, useActiveMonitor } from "../components/active-monitor.tsx";
import { LockSurface, lockStyles } from "../components/lock-surface.tsx";
import { LOCK_FADE_MS } from "../motion.ts";
import { LockScreenContent } from "./lock-screen-content.tsx";

/**
 * Wayland session-lock overlay across every monitor, with GNOME's shield → unlock flow on the
 * active one: the one the compositor gave the keyboard or last clicked, else the first. The
 * others show only the blurred wallpaper and scrim.
 */
export function LockScreen() {
  useAtomMount(logindLockWatcher);
  // Kept mounted, so setting them from a window's ref or an effect runs straight away. An unmounted
  // fn atom only runs once something mounts it, and then only for the last value set.
  useAtomMount(assignLockWindow);
  useAtomMount(finishUnlock);
  const state = AsyncResult.getOrElse(useAtomValue(sessionLockState), () => ({
    locked: false,
    monitors: [],
  }));

  // Remounted for every lock, so each starts with nothing faded out.
  return state.locked ? <LockWindows monitors={state.monitors} /> : null;
}

function monitorKey(monitor: Gdk.Monitor, index: number): string {
  return monitor.getConnector() ?? `monitor-${index}`;
}

/**
 * A lock surface on every monitor, each fading in once it maps. Once the password checks out,
 * every surface fades out, and only then is the session lock released. With animations off, or no
 * monitors, it's released straight away.
 */
function LockWindows(props: { monitors: ReadonlyArray<Gdk.Monitor> }) {
  const { active, activate } = useActiveMonitor(props.monitors);
  const isUnlocking = useAtomValue(lockUnlocking);
  const unlock = useAtomSet(finishUnlock);
  const fadedRef = useRef(new Set<Gdk.Monitor>());
  const unlockedRef = useRef(false);
  const isUnlockingRef = useRef(false);
  const monitorsRef = useRef(props.monitors);

  const markMonitorFaded = useCallback(
    (monitor: Gdk.Monitor) => {
      fadedRef.current.add(monitor);

      if (
        isUnlockingRef.current &&
        !unlockedRef.current &&
        monitorsRef.current.every((item) => fadedRef.current.has(item))
      ) {
        unlockedRef.current = true;
        unlock();
      }
    },
    [unlock],
  );

  // Runs after the surfaces' own effects, which may already have reported their fade done (with
  // animations off, `done` fires synchronously). Releases the lock once every monitor has faded,
  // including when there are none or one was unplugged, and forgets the fade if a new lock
  // cancels it.
  useEffect(() => {
    isUnlockingRef.current = isUnlocking;
    monitorsRef.current = props.monitors;

    if (!isUnlocking) {
      unlockedRef.current = false;
      fadedRef.current.clear();
      return;
    }

    if (!unlockedRef.current && props.monitors.every((item) => fadedRef.current.has(item))) {
      unlockedRef.current = true;
      unlock();
    }
  }, [isUnlocking, props.monitors, unlock]);

  return (
    <>
      {props.monitors.map((monitor, index) => (
        <LockMonitorWindow
          key={monitorKey(monitor, index)}
          monitor={monitor}
          active={monitor === active}
          onActivate={() => activate(monitor)}
          isUnlocking={isUnlocking}
          onFaded={markMonitorFaded}
        />
      ))}
    </>
  );
}

function LockMonitorWindow(props: {
  monitor: Gdk.Monitor;
  active: boolean;
  onActivate: () => void;
  isUnlocking: boolean;
  onFaded: (monitor: Gdk.Monitor) => void;
}) {
  const settings = AsyncResult.getOrElse(useAtomValue(shellSettings), () => null);
  const wallpaper =
    settings === null ? null : lockWallpaper(settings, props.monitor.getConnector());
  const assign = useAtomSet(assignLockWindow);
  const assignedRef = useRef(false);
  const surfaceRef = useRef<Gtk.Box | null>(null);
  const [isMapped, setIsMapped] = useState(false);
  const { monitor, isUnlocking, onFaded } = props;

  // Clear before it first draws. Stable, so a re-render never resets it mid-fade.
  const hideSurface = useCallback((box: Gtk.Box | null) => {
    if (box !== null && box !== surfaceRef.current) {
      surfaceRef.current = box;
      box.setOpacity(0);
    }
  }, []);

  // Fades the window's contents rather than the window, so the lock surface itself stays opaque
  // and never relies on the compositor to keep the desktop hidden behind it. Adwaita skips straight
  // to the end with animations off, or on a surface that isn't mapped, so neither holds anything up.
  useEffect(() => {
    const box = surfaceRef.current;

    if (box === null || (!isUnlocking && !isMapped)) {
      return;
    }

    const animation = Adw.TimedAnimation.new(
      box,
      box.getOpacity(),
      isUnlocking ? 0 : 1,
      LOCK_FADE_MS,
      Adw.PropertyAnimationTarget.new(box, "opacity"),
    );

    if (isUnlocking) {
      // Eased at both ends, like the greeter's, so it dissolves rather than cuts.
      animation.setEasing(Adw.Easing.EASE_IN_OUT_CUBIC);
      animation.connect("done", () => onFaded(monitor));
    } else {
      animation.setEasing(Adw.Easing.EASE_OUT_CUBIC);
    }

    animation.play();

    return () => animation.pause();
  }, [isMapped, isUnlocking, onFaded, monitor]);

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
    <GtkWindow
      ref={attachLockSurface}
      visible={false}
      decorated={false}
      cssClasses={[lockStyles.window]}
      onNotifyIsActive={(isActive) => {
        if (isActive) {
          props.onActivate();
        }
      }}
      controllers={monitorActivationControllers(props)}
    >
      <GtkBox ref={hideSurface} hexpand vexpand onMap={() => setIsMapped(true)}>
        <LockSurface wallpaper={wallpaper} content={props.active ? <LockScreenContent /> : null} />
      </GtkBox>
    </GtkWindow>
  );
}
