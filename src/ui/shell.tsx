import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import { AdwApplication } from "@gtkx/jsx/adw";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { bindShellActions } from "../services/actions.ts";
import { lockSession } from "../state/lock-screen.ts";
import { monitors } from "../state/monitors.ts";
import { userStylesheet } from "../state/user-stylesheet.ts";
import { Bar } from "./bar/bar.tsx";
import { LockScreen } from "./lock-screen/lock-screen.tsx";
import { Osd } from "./osd/osd.tsx";
import { PolkitDialog } from "./polkit/polkit-dialog.tsx";

/** The whole shell: one bar on every monitor, plus OSD, lock screen and polkit dialogs. */
export function Shell() {
  const monitorList = AsyncResult.getOrElse(useAtomValue(monitors), () => []);
  const lock = useAtomSet(lockSession);
  useAtomMount(userStylesheet);

  return (
    <AdwApplication
      onStartup={(application) => {
        // Keeps the shell running when the last monitor, and with it the last window, goes away.
        application.hold();
        // GNOME Shell is always dark, and the shell's colors are GNOME's dark ones.
        application.getStyleManager().setColorScheme(Adw.ColorScheme.FORCE_DARK);
        bindShellActions(application, {
          lock: () => lock(),
        });
      }}
    >
      {monitorList.map((monitor, index) => (
        <Bar key={monitor.getConnector() ?? index} monitor={monitor} edge="top" />
      ))}
      <Osd />
      <LockScreen />
      <PolkitDialog />
    </AdwApplication>
  );
}
