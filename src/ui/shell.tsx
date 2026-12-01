import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import { AdwApplication } from "@gtkx/jsx/adw";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { bindShellActions } from "../services/actions.ts";
import { stepVolume, toggleMicMute, toggleSpeakerMute } from "../state/audio.ts";
import { stepBrightness } from "../state/brightness.ts";
import { idleWatcher } from "../state/idle.ts";
import { toggleLauncher } from "../state/launcher.ts";
import { lockSession } from "../state/lock-screen.ts";
import { mediaNext, mediaPlayers, mediaPlayPause, mediaPrevious } from "../state/media.ts";
import { monitors } from "../state/monitors.ts";
import { notificationState } from "../state/notifications.ts";
import { trayItems } from "../state/tray.ts";
import { userStylesheet } from "../state/user-stylesheet.ts";
import { Bar } from "./bar/bar.tsx";
import { LauncherWindow } from "./launcher/launcher-window.tsx";
import { LockScreen } from "./lock-screen/lock-screen.tsx";
import { NotificationBanner } from "./notifications/notification-banner.tsx";
import { Osd } from "./osd/osd.tsx";
import { PolkitDialog } from "./polkit/polkit-dialog.tsx";
import { PowerDialog } from "./power/power-dialog.tsx";

/**
 * The whole shell: the bar, plus the app launcher, notification banners, OSD, lock screen, polkit
 * and power dialogs, and idle handling.
 */
export function Shell() {
  const monitorList = AsyncResult.getOrElse(useAtomValue(monitors), () => []);
  // Wayland has no primary monitor, so default to the first one GDK lists until settings land.
  const barMonitors = monitorList.slice(0, 1);
  const lock = useAtomSet(lockSession);
  const launcher = useAtomSet(toggleLauncher);
  const brightness = useAtomSet(stepBrightness);
  const volume = useAtomSet(stepVolume);
  const speakerMute = useAtomSet(toggleSpeakerMute);
  const micMute = useAtomSet(toggleMicMute);
  const playPause = useAtomSet(mediaPlayPause);
  const next = useAtomSet(mediaNext);
  const previous = useAtomSet(mediaPrevious);
  useAtomMount(userStylesheet);
  useAtomMount(idleWatcher);
  // Keeps the tray's watcher and host on the bus with no bar, so apps' icons are there when one comes.
  useAtomMount(trayItems);
  // Serves the notification daemon from the start, so no app's notification goes missing.
  useAtomMount(notificationState);
  // Follows media players from the start, so the media keys work before the clock panel opens.
  useAtomMount(mediaPlayers);

  return (
    <AdwApplication
      onStartup={(application) => {
        // Keeps the shell running when the last monitor, and with it the last window, goes away.
        application.hold();
        // GNOME Shell is always dark, and the shell's colors are GNOME's dark ones.
        application.getStyleManager().setColorScheme(Adw.ColorScheme.FORCE_DARK);
        bindShellActions(application, {
          lock: () => lock(),
          "launcher-toggle": () => launcher(),
          "brightness-up": () => brightness("up"),
          "brightness-down": () => brightness("down"),
          "volume-up": () => volume("up"),
          "volume-down": () => volume("down"),
          "volume-mute": () => speakerMute(),
          "mic-mute": () => micMute(),
          "media-play-pause": () => playPause(),
          "media-next": () => next(),
          "media-previous": () => previous(),
        });
      }}
    >
      {barMonitors.map((monitor, index) => (
        <Bar key={monitor.getConnector() ?? index} monitor={monitor} edge="top" />
      ))}
      <NotificationBanner monitor={barMonitors[0] ?? null} />
      <LauncherWindow />
      <Osd />
      <LockScreen />
      <PolkitDialog />
      <PowerDialog />
    </AdwApplication>
  );
}
