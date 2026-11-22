import { useAtomMount, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import { AdwApplication } from "@gtkx/jsx/adw";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { monitors } from "../state/monitors.ts";
import { userStylesheet } from "../state/user-stylesheet.ts";
import { Bar } from "./bar/bar.tsx";

/** The whole shell: one bar on every monitor. */
export function Shell() {
  const monitorList = AsyncResult.getOrElse(useAtomValue(monitors), () => []);
  useAtomMount(userStylesheet);

  return (
    <AdwApplication
      onStartup={(application) => {
        // Keeps the shell running when the last monitor, and with it the last window, goes away.
        application.hold();
        // GNOME Shell is always dark, and the shell's colors are GNOME's dark ones.
        application.getStyleManager().setColorScheme(Adw.ColorScheme.FORCE_DARK);
      }}
    >
      {monitorList.map((monitor, index) => (
        <Bar key={monitor.getConnector() ?? index} monitor={monitor} edge="top" />
      ))}
    </AdwApplication>
  );
}
