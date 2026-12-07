import { useAtomMount, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import type * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import type * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { AdwApplication } from "@gtkx/jsx/adw";
import { GtkWindow } from "@gtkx/jsx/gtk";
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
import { GreeterContent } from "./greeter-content.tsx";

// Its own ID, so it never stands in for a running shell. A greeter has no session bus to
// register on, which a non-unique app doesn't need.
const GREETER_APP_ID = "io.github.TB516.HydatosGreeter";

/**
 * The login screen `greetd` runs: the lock screen's look on every monitor, with the login on the
 * active one. `onSessionStarted` runs once greetd has the session to start, which it does once
 * the greeter exits.
 */
export function Greeter(props: { onSessionStarted: () => void }) {
  const step = useAtomValue(greeterStep);
  const { onSessionStarted } = props;

  useEffect(() => {
    if (step.step === "started") {
      onSessionStarted();
    }
  }, [step.step, onSessionStarted]);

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
      <GreeterWindows />
    </AdwApplication>
  );
}

/**
 * A full-screen surface on every monitor with the blurred wallpaper and scrim, and the login on
 * the active one: the one last clicked or given the keyboard by the compositor, else the first.
 */
export function GreeterWindows() {
  useAtomMount(greeterStartup);
  const monitors = AsyncResult.getOrElse(useAtomValue(greeterMonitors), () => []);
  const settings = AsyncResult.getOrElse(useAtomValue(greeterSettings), () => null);
  const { active, activate } = useActiveMonitor(monitors);

  return (
    <>
      {monitors.map((monitor, index) => (
        <GreeterWindow
          key={monitor.getConnector() ?? `monitor-${index}`}
          monitor={monitor}
          wallpaper={settings === null ? null : lockWallpaper(settings, monitor.getConnector())}
          active={monitor === active}
          onActivate={() => activate(monitor)}
        />
      ))}
    </>
  );
}

/**
 * One monitor's greeter surface, on layer-shell's overlay layer over the whole monitor. Only the
 * active one asks for the keyboard to itself, so the compositor moves it along with the login.
 */
function GreeterWindow(props: {
  monitor: Gdk.Monitor;
  wallpaper: Wallpaper | null;
  active: boolean;
  onActivate: () => void;
}) {
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);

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
      <LockSurface wallpaper={props.wallpaper} content={props.active ? <GreeterContent /> : null} />
    </GtkWindow>
  );
}
