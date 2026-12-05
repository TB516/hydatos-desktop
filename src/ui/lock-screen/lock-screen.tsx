import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import type * as Gdk from "@gtkx/gi/gdk";
import { GtkBox, GtkOverlay, GtkWindow } from "@gtkx/jsx/gtk";
import * as Gtk from "@gtkx/gi/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useRef } from "react";
import { assignLockWindow, logindLockWatcher, sessionLockState } from "../../state/lock-screen.ts";
import { shellSettings } from "../../state/settings.ts";
import { lockWallpaper } from "../../state/wallpaper.ts";
import { theme } from "../theme.ts";
import { WallpaperSurface } from "../wallpaper/wallpaper-surface.tsx";
import { LockScreenContent } from "./lock-screen-content.tsx";

const lockSurface = css`
  background-color: ${theme.lockBg};
  color: ${theme.cardFg};
`;

// Blurs the lock screen's wallpaper image behind the scrim, like GNOME Shell, scaled slightly
// inside an overflow-hidden parent so the blur doesn't fade in at the screen edges.
const blurredWallpaper = css`
  filter: blur(24px);
  transform: scale(1.1);
`;

// Dims the wallpaper, so the clock and the prompt stay readable on a bright one.
const scrim = css`
  background-color: alpha(${theme.lockBg}, 0.65);
`;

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

function LockMonitorWindow(props: { monitor: Gdk.Monitor }) {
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
    <GtkWindow ref={attachLockSurface} visible={false} decorated={false} cssClasses={[lockSurface]}>
      <GtkOverlay
        overlay={[
          <GtkBox
            key="scrim"
            visible={wallpaper !== null}
            canTarget={false}
            cssClasses={["hydatos-lock-scrim", scrim]}
          />,
          <LockScreenContent key="content" />,
        ]}
      >
        <GtkBox hexpand vexpand canTarget={false} overflow={Gtk.Overflow.HIDDEN}>
          <GtkBox
            hexpand
            vexpand
            canTarget={false}
            cssClasses={wallpaper?.kind === "image" ? [blurredWallpaper] : []}
          >
            <WallpaperSurface wallpaper={wallpaper} />
          </GtkBox>
        </GtkBox>
      </GtkOverlay>
    </GtkWindow>
  );
}
