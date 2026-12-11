import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import { AdwApplication } from "@gtkx/jsx/adw";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useRef } from "react";
import { bindShellActions } from "../services/actions.ts";
import { stepVolume, toggleMicMute, toggleSpeakerMute, volumeCapWatcher } from "../state/audio.ts";
import { stepBrightness } from "../state/brightness.ts";
import { idleWatcher } from "../state/idle.ts";
import { closeLauncher, toggleLauncher } from "../state/launcher.ts";
import { lockSession, sessionLockState } from "../state/lock-screen.ts";
import { mediaNext, mediaPlayers, mediaPlayPause, mediaPrevious } from "../state/media.ts";
import { barMonitors, monitors } from "../state/monitors.ts";
import { notificationDaemonReady, shownNotifications } from "../state/notifications.ts";
import { moduleEnabled, settingsErrorNotifier, shellSettings } from "../state/settings.ts";
import { trayItems } from "../state/tray.ts";
import { userStylesheet } from "../state/user-stylesheet.ts";
import { desktopWallpaper } from "../state/wallpaper.ts";
import { Bar } from "./bar/bar.tsx";
import { DesktopReveal } from "./components/desktop-fade-in.tsx";
import { LauncherWindow } from "./launcher/launcher-window.tsx";
import { LockScreen } from "./lock-screen/lock-screen.tsx";
import { WifiPasswordDialog } from "./network/wifi-password-dialog.tsx";
import { NotificationBanner } from "./notifications/notification-banner.tsx";
import { Osd } from "./osd/osd.tsx";
import { PolkitDialog } from "./polkit/polkit-dialog.tsx";
import { PowerDialog } from "./power/power-dialog.tsx";
import { WallpaperWindow } from "./wallpaper/wallpaper-window.tsx";

/**
 * The whole shell: the bar and wallpapers, plus the app launcher, notification banners, OSD, lock screen, polkit,
 * power and Wi-Fi password dialogs, and idle handling, each optional module only while the
 * settings turn it on.
 */
export function Shell() {
  const settings = AsyncResult.getOrElse(useAtomValue(shellSettings), () => null);
  const attached = AsyncResult.getOrElse(useAtomValue(monitors), () => []);
  const bars = useAtomValue(barMonitors);
  const wallpaper = useAtomValue(moduleEnabled("wallpaper"));
  const lockScreen = useAtomValue(moduleEnabled("lockScreen"));
  const lockState = AsyncResult.getOrElse(useAtomValue(sessionLockState), () => null);
  const locked = lockState !== null && lockState.phase !== "unlocked";
  const polkit = useAtomValue(moduleEnabled("polkit"));
  const notifications = useAtomValue(moduleEnabled("notifications"));
  const notificationsReady = useAtomValue(notificationDaemonReady);
  const launcherEnabled = useAtomValue(moduleEnabled("launcher"));
  const lock = useAtomSet(lockSession);
  const launcher = useAtomSet(toggleLauncher);
  const closeLauncherNow = useAtomSet(closeLauncher);
  // Actions are bound once, at startup, so the launcher's keybind checks this for the module.
  const launcherEnabledNow = useRef(launcherEnabled);
  const brightness = useAtomSet(stepBrightness);
  const volume = useAtomSet(stepVolume);
  const speakerMute = useAtomSet(toggleSpeakerMute);
  const micMute = useAtomSet(toggleMicMute);
  const playPause = useAtomSet(mediaPlayPause);
  const next = useAtomSet(mediaNext);
  const previous = useAtomSet(mediaPrevious);
  useEffect(() => {
    launcherEnabledNow.current = launcherEnabled;

    if (!launcherEnabled) {
      closeLauncherNow();
    }
  }, [launcherEnabled, closeLauncherNow]);
  useAtomMount(userStylesheet);
  useAtomMount(idleWatcher);
  // Turns the speaker down when the settings lower the maximum volume below it.
  useAtomMount(volumeCapWatcher);
  // Keeps the tray's watcher and host on the bus with no bar, so apps' icons are there when one comes.
  useAtomMount(trayItems);
  // Serves the notification daemon from the start while the module is on, so no app's
  // notification goes missing.
  useAtomMount(shownNotifications);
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
          lock: () => lock("shortcut or CLI"),
          "launcher-toggle": () => {
            if (launcherEnabledNow.current) {
              launcher();
            }
          },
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
      {/* Wait for the daemon to claim its bus name so startup settings errors reach the user. */}
      {settings !== null && notificationsReady && <SettingsErrorWatcher />}
      {/* The wallpapers and bars that show together, like at startup, fade in together. */}
      <DesktopReveal>
        {settings !== null &&
          wallpaper &&
          attached.map((monitor, index) => (
            <WallpaperWindow
              key={monitor.getConnector() ?? index}
              monitor={monitor}
              wallpaper={desktopWallpaper(settings, monitor.getConnector())}
            />
          ))}
        {settings !== null &&
          bars.map((monitor, index) => (
            <Bar key={monitor.getConnector() ?? index} monitor={monitor} edge={settings.bar.edge} />
          ))}
      </DesktopReveal>
      {notifications && <NotificationBanner monitor={bars[0] ?? null} />}
      {launcherEnabled && <LauncherWindow />}
      <Osd />
      {/* Keep the unlock UI mounted if the lock screen module is turned off while locked. */}
      {(lockScreen || locked) && <LockScreen />}
      {polkit && <PolkitDialog />}
      <PowerDialog />
      <WifiPasswordDialog />
    </AdwApplication>
  );
}

function SettingsErrorWatcher() {
  useAtomMount(settingsErrorNotifier);
  return null;
}
