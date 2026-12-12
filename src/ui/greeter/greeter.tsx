import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import type * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import type * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { AdwApplication } from "@gtkx/jsx/adw";
import { GtkBox, GtkOverlay, GtkWindow } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  greeterMonitors,
  greeterSettings,
  greeterStartup,
  greeterStep,
} from "../../state/greeter.ts";
import { lockWallpaper } from "../../state/wallpaper.ts";
import type { Wallpaper } from "../../state/wallpaper.ts";
import { monitorActivationControllers, useActiveMonitor } from "../components/active-monitor.tsx";
import { LockSurface, lockStyles } from "../components/lock-surface.tsx";
import { LOCK_FADE_MS } from "../motion.ts";
import { theme } from "../theme.ts";
import { GreeterContent } from "./greeter-content.tsx";

// Its own ID, so it never stands in for a running shell. A greeter has no session bus to
// register on, which a non-unique app doesn't need.
const GREETER_APP_ID = "io.github.TB516.HydatosGreeter";

const veil = css`
  background-color: ${theme.transitionBg};
`;

/**
 * The login screen `greetd` runs: the lock screen's look on every monitor, with the login on the
 * active one. `onSessionStarted` runs once greetd has the session to start, which it does once
 * the greeter exits, and the screen has faded out.
 */
export function Greeter(props: { onSessionStarted: () => void }) {
  return (
    <AdwApplication
      applicationId={GREETER_APP_ID}
      flags={Gio.ApplicationFlags.NON_UNIQUE}
      onStartup={(application) => {
        // Keeps the greeter running while monitors come and go.
        application.hold();
        application.getStyleManager().setColorScheme(Adw.ColorScheme.FORCE_DARK);
      }}
    >
      <GreeterWindows onSessionStarted={props.onSessionStarted} />
    </AdwApplication>
  );
}

/**
 * A full-screen surface on every monitor with the blurred wallpaper and scrim, and the login on
 * the active one: the one last clicked or given the keyboard by the compositor, else the first.
 * Once greetd has the session to start, every surface fades to `--hydatos-transition-bg`, so the
 * compositor's first frame follows without a hard cut, and then `onSessionStarted` runs. With
 * animations off, or no monitors, it runs straight away.
 */
function monitorKey(monitor: Gdk.Monitor, index: number): string {
  return monitor.getConnector() ?? `monitor-${index}`;
}

export function GreeterWindows(props: { onSessionStarted: () => void }) {
  useAtomMount(greeterStartup);
  const monitors = AsyncResult.getOrElse(useAtomValue(greeterMonitors), () => []);
  const settings = AsyncResult.getOrElse(useAtomValue(greeterSettings), () => null);
  const isLeaving = useAtomValue(greeterStep).step === "started";
  const [fadedKeys, setFadedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const { active, activate } = useActiveMonitor(monitors);
  const { onSessionStarted } = props;
  const startedRef = useRef(false);
  const markMonitorFaded = useCallback((key: string) => {
    setFadedKeys((previous) => {
      if (previous.has(key)) {
        return previous;
      }

      const next = new Set(previous);
      next.add(key);
      return next;
    });
  }, []);
  const allFaded = monitors.every((monitor, index) => fadedKeys.has(monitorKey(monitor, index)));

  useEffect(() => {
    if (!startedRef.current && isLeaving && allFaded) {
      startedRef.current = true;
      onSessionStarted();
    }
  }, [isLeaving, allFaded, onSessionStarted]);

  return (
    <>
      {monitors.map((monitor, index) => {
        const key = monitorKey(monitor, index);

        return (
          <GreeterWindow
            key={key}
            monitorKey={key}
            monitor={monitor}
            wallpaper={settings === null ? null : lockWallpaper(settings, monitor.getConnector())}
            active={monitor === active}
            onActivate={() => activate(monitor)}
            isLeaving={isLeaving}
            onFaded={markMonitorFaded}
          />
        );
      })}
    </>
  );
}

/**
 * One monitor's greeter surface, on layer-shell's overlay layer over the whole monitor. Only the
 * active one asks for the keyboard to itself, so the compositor moves it along with the login.
 */
function GreeterWindow(props: {
  monitorKey: string;
  monitor: Gdk.Monitor;
  wallpaper: Wallpaper | null;
  active: boolean;
  onActivate: () => void;
  isLeaving: boolean;
  onFaded: (monitorKey: string) => void;
}) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);
  const { monitorKey: key, onFaded } = props;
  const handleFaded = useCallback(() => onFaded(key), [onFaded, key]);

  // Runs before GTK first shows the window, which layer-shell requires.
  const makeLayerSurface = useCallback(
    (window: Gtk.Window | null) => {
      windowRef.current = window;

      if (window === null) {
        return;
      }

      if (!LayerShell.isLayerWindow(window)) {
        LayerShell.initForWindow(window);
        LayerShell.setNamespace(window, "hydatos-greeter");
        LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
        LayerShell.setExclusiveZone(window, -1);

        for (const edge of [
          LayerShell.Edge.TOP,
          LayerShell.Edge.BOTTOM,
          LayerShell.Edge.LEFT,
          LayerShell.Edge.RIGHT,
        ]) {
          LayerShell.setAnchor(window, edge, true);
        }
      }

      LayerShell.setMonitor(window, props.monitor);
      setIsLayerSurface(true);
    },
    [props.monitor],
  );

  // The rest still take a click, which makes them the active one.
  useEffect(() => {
    if (windowRef.current !== null && isLayerSurface) {
      LayerShell.setKeyboardMode(
        windowRef.current,
        props.active ? LayerShell.KeyboardMode.EXCLUSIVE : LayerShell.KeyboardMode.ON_DEMAND,
      );
    }
  }, [props.active, isLayerSurface]);

  return (
    <GtkWindow
      ref={makeLayerSurface}
      visible={isLayerSurface}
      decorated={false}
      cssClasses={[lockStyles.window]}
      onNotifyIsActive={(isActive) => {
        if (isActive) {
          props.onActivate();
        }
      }}
      controllers={monitorActivationControllers(props)}
    >
      <GtkOverlay
        overlay={props.isLeaving ? [<FadeOut key="fade-out" onFaded={handleFaded} />] : []}
      >
        <LockSurface
          wallpaper={props.wallpaper}
          content={props.active ? <GreeterContent /> : null}
        />
      </GtkOverlay>
    </GtkWindow>
  );
}

/**
 * Covers the surface in `--hydatos-transition-bg`, fading in from clear, and takes the clicks
 * meanwhile. `onFaded` runs once it's opaque. Adwaita finishes straight away when the system turns
 * animations off, and then so does this.
 */
function FadeOut(props: { onFaded: () => void }) {
  const boxRef = useRef<Gtk.Box | null>(null);
  const { onFaded } = props;

  // Clear before it first draws. Stable, so a re-render never resets it mid-fade.
  const setBoxRef = useCallback((box: Gtk.Box | null) => {
    boxRef.current = box;
    box?.setOpacity(0);
  }, []);

  // Play from an effect rather than `onMap` so an unmapped monitor still skips straight to `done`
  // instead of holding up greeter exit.
  useEffect(() => {
    const box = boxRef.current;

    if (box === null) {
      return;
    }

    const animation = new Adw.TimedAnimation({
      widget: box,
      valueFrom: 0,
      valueTo: 1,
      duration: LOCK_FADE_MS,
      // Eased at both ends, so the screen visibly dissolves into the compositor's first black
      // frame rather than cutting to it.
      easing: Adw.Easing.EASE_IN_OUT_CUBIC,
      target: Adw.PropertyAnimationTarget.new(box, "opacity"),
    });
    // `done` comes before GTK draws the last frame, but eased in and out over this short a fade,
    // the frame before it is already all but opaque.
    animation.connect("done", onFaded);
    animation.play();

    return () => animation.pause();
  }, [onFaded]);

  return <GtkBox ref={setBoxRef} hexpand vexpand cssClasses={[veil]} />;
}
