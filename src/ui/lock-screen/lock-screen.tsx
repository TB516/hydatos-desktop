import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import { injectGlobal } from "@gtkx/css";
import type * as Gdk from "@gtkx/gi/gdk";
import * as GObject from "@gtkx/gi/gobject";
import type * as Gtk from "@gtkx/gi/gtk";
import { GtkBox } from "@gtkx/jsx/gtk";
import { createPortal } from "@gtkx/react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lockWindowClass } from "../../services/session-lock.ts";
import type { LockMonitor } from "../../state/lock-screen.ts";
import {
  finishUnlock,
  lockUnlocking,
  logindLockWatcher,
  sessionLockState,
} from "../../state/lock-screen.ts";
import { shellSettings } from "../../state/settings.ts";
import { lockWallpaper } from "../../state/wallpaper.ts";
import { monitorActivationControllers, useActiveMonitor } from "../components/active-monitor.tsx";
import { LockSurface } from "../components/lock-surface.tsx";
import { theme } from "../theme.ts";
import { LOCK_FADE_MS } from "../motion.ts";
import { LockScreenContent } from "./lock-screen-content.tsx";

// The session lock's own windows, dark from the moment the compositor shows them, before or
// without any content from here.
injectGlobal(`
  window.${lockWindowClass} {
    background-color: ${theme.lockBg};
    color: ${theme.cardFg};
  }
`);

/**
 * Wayland session-lock overlay across every monitor, with GNOME's shield → unlock flow on the
 * active one: the one the compositor gave the keyboard or last clicked, else the first. The
 * others show only the blurred wallpaper and scrim.
 */
export function LockScreen() {
  useAtomMount(logindLockWatcher);
  // Kept mounted, so setting it from an effect runs straight away. An unmounted fn atom only runs
  // once something mounts it, and then only for the last value set.
  useAtomMount(finishUnlock);
  const state = AsyncResult.getOrElse(useAtomValue(sessionLockState), () => null);

  // Remounted for every lock, so each starts with nothing faded out.
  if (state === null || state.phase === "unlocked") {
    return null;
  }

  return <LockSurfaces monitors={state.monitors} />;
}

/**
 * How long a right password waits on the fade-out before it unlocks anyway, so a stuck or missing
 * animation can never hold the session locked.
 */
export const LOCK_FADE_LIMIT_MS = 1000;

/**
 * Fills each monitor's lock surface, each fading in once it maps. The session lock owns the
 * windows: this only portals content into them, so a remount here never touches a lock surface.
 * Once the password checks out, every monitor fades out, and only then is the session lock
 * released, or after `LOCK_FADE_LIMIT_MS` at the latest. With animations off, or no monitors,
 * it's released straight away.
 */
function LockSurfaces(props: { monitors: ReadonlyArray<LockMonitor> }) {
  const monitors = useMemo(() => props.monitors.map((entry) => entry.monitor), [props.monitors]);
  const { active, activate } = useActiveMonitor(monitors);
  const isUnlocking = useAtomValue(lockUnlocking);
  const unlock = useAtomSet(finishUnlock);
  const [faded, setFaded] = useState<ReadonlySet<Gdk.Monitor>>(new Set());

  // Forgets the fade if a new lock cancels it, so a retry fades every monitor out again.
  if (!isUnlocking && faded.size > 0) {
    setFaded(new Set());
  }

  const markMonitorFaded = useCallback((monitor: Gdk.Monitor) => {
    setFaded((previous) => new Set(previous).add(monitor));
  }, []);

  // Including when there are no monitors, or the last one still fading was unplugged.
  const allFaded = isUnlocking && monitors.every((monitor) => faded.has(monitor));

  useEffect(() => {
    if (!isUnlocking) {
      return;
    }

    if (allFaded) {
      unlock();
      return;
    }

    const timer = setTimeout(unlock, LOCK_FADE_LIMIT_MS);

    return () => clearTimeout(timer);
  }, [isUnlocking, allFaded, unlock]);

  return (
    <>
      {props.monitors.map(({ id, monitor, window }) =>
        createPortal(
          <LockMonitorContent
            monitor={monitor}
            window={window}
            active={monitor === active}
            activate={activate}
            isUnlocking={isUnlocking}
            onFaded={markMonitorFaded}
          />,
          window,
          String(id),
        ),
      )}
    </>
  );
}

function LockMonitorContent(props: {
  monitor: Gdk.Monitor;
  window: Gtk.Window;
  active: boolean;
  activate: (monitor: Gdk.Monitor) => void;
  isUnlocking: boolean;
  onFaded: (monitor: Gdk.Monitor) => void;
}) {
  const settings = AsyncResult.getOrElse(useAtomValue(shellSettings), () => null);
  const wallpaper =
    settings === null ? null : lockWallpaper(settings, props.monitor.getConnector());
  const surfaceRef = useRef<Gtk.Box | null>(null);
  const [isMapped, setIsMapped] = useState(false);
  const { monitor, window, activate, isUnlocking, onFaded } = props;

  // Clear before it first draws. Stable, so a re-render never resets it mid-fade.
  const hideSurface = useCallback((box: Gtk.Box | null) => {
    if (box !== null && box !== surfaceRef.current) {
      surfaceRef.current = box;
      box.setOpacity(0);
    }
  }, []);

  // Fades the content rather than the window, so the lock surface itself stays opaque and never
  // relies on the compositor to keep the desktop hidden behind it. Adwaita skips straight to the
  // end with animations off, or on a surface that isn't mapped, so neither holds anything up.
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

    // A connected handler keeps the animation, and through this closure the lock surface, alive
    // for good, so it's disconnected again even once it has run.
    let doneHandlerId: bigint | null = null;

    if (isUnlocking) {
      // Eased at both ends, like the greeter's, so it dissolves rather than cuts.
      animation.setEasing(Adw.Easing.EASE_IN_OUT_CUBIC);
      doneHandlerId = animation.connect("done", () => onFaded(monitor));
    } else {
      animation.setEasing(Adw.Easing.EASE_OUT_CUBIC);
    }

    animation.play();

    return () => {
      animation.pause();

      if (doneHandlerId !== null) {
        GObject.signalHandlerDisconnect(animation, doneHandlerId);
      }
    };
  }, [isMapped, isUnlocking, onFaded, monitor]);

  // The compositor giving this monitor's surface the keyboard makes it the active one, as does it
  // already having it when the content mounts.
  useEffect(() => {
    if (window.isActive()) {
      activate(monitor);
    }

    const handlerId = window.connect("notify::is-active", () => {
      if (window.isActive()) {
        activate(monitor);
      }
    });

    return () => GObject.signalHandlerDisconnect(window, handlerId);
  }, [window, monitor, activate]);

  return (
    <GtkBox
      ref={hideSurface}
      hexpand
      vexpand
      onMap={() => setIsMapped(true)}
      controllers={monitorActivationControllers({
        active: props.active,
        onActivate: () => activate(monitor),
      })}
    >
      <LockSurface wallpaper={wallpaper} content={props.active ? <LockScreenContent /> : null} />
    </GtkBox>
  );
}
