import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gtk from "@gtkx/gi/gtk";
import { GtkWindow } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useRef } from "react";
import { assignLockWindow, logindLockWatcher, sessionLockState } from "../../state/lock-screen.ts";
import { shellSettings } from "../../state/settings.ts";
import { lockWallpaper } from "../../state/wallpaper.ts";
import { monitorActivationControllers, useActiveMonitor } from "../components/active-monitor.tsx";
import { LockSurface, lockStyles } from "../components/lock-surface.tsx";
import { LockScreenContent } from "./lock-screen-content.tsx";

/**
 * Wayland session-lock overlay across every monitor, with GNOME's shield → unlock flow on the
 * active one: the one the compositor gave the keyboard or last clicked, else the first. The
 * others show only the blurred wallpaper and scrim.
 */
export function LockScreen() {
  useAtomMount(logindLockWatcher);
  // Kept mounted, so setting it from a window's ref runs straight away. An unmounted fn atom only
  // runs once something mounts it, and then only for the last value set.
  useAtomMount(assignLockWindow);
  const state = AsyncResult.getOrElse(useAtomValue(sessionLockState), () => ({
    locked: false,
    monitors: [],
  }));
  const { active, activate } = useActiveMonitor(state.monitors);

  if (!state.locked) {
    return null;
  }

  return (
    <>
      {state.monitors.map((monitor, index) => (
        <LockMonitorWindow
          key={monitor.getConnector() ?? `monitor-${index}`}
          monitor={monitor}
          active={monitor === active}
          onActivate={() => activate(monitor)}
        />
      ))}
    </>
  );
}

function LockMonitorWindow(props: {
  monitor: Gdk.Monitor;
  active: boolean;
  onActivate: () => void;
}) {
  const settings = AsyncResult.getOrElse(useAtomValue(shellSettings), () => null);
  const wallpaper =
    settings === null ? null : lockWallpaper(settings, props.monitor.getConnector());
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
      <LockSurface wallpaper={wallpaper} content={props.active ? <LockScreenContent /> : null} />
    </GtkWindow>
  );
}
