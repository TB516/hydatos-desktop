import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { Layer, Logger } from "effect";
import type { LogLevel } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { Audio } from "../services/audio/audio.ts";
import { Authenticator } from "../services/authenticator.ts";
import { Battery } from "../services/battery.ts";
import { Bluetooth } from "../services/bluetooth.ts";
import { Brightness } from "../services/brightness.ts";
import { DarkStyle } from "../services/dark-style.ts";
import { NotificationCenter } from "../services/notifications/center.ts";
import { DoNotDisturb } from "../services/notifications/do-not-disturb.ts";
import { IdleMonitor } from "../services/idle-monitor.ts";
import { KeyboardBacklight } from "../services/keyboard-backlight.ts";
import { InstalledApps } from "../services/launcher/apps.ts";
import { Launcher } from "../services/launcher/launcher.ts";
import { AppUsage } from "../services/launcher/usage.ts";
import { Logind } from "../services/logind.ts";
import { Media } from "../services/media/media.ts";
import { Monitors } from "../services/monitors.ts";
import { Network } from "../services/network/network.ts";
import { Notifications } from "../services/notifications/notifications.ts";
import { Polkit } from "../services/polkit/polkit.ts";
import { PowerProfiles } from "../services/power-profiles.ts";
import { SessionLock } from "../services/session-lock.ts";
import { Settings } from "../services/settings/settings.ts";
import { SystemUpdate } from "../services/system-update.ts";
import { Tailscale } from "../services/tailscale.ts";
import { TimeZone } from "../services/timezone.ts";
import { Tray } from "../services/tray/tray.ts";

const syslogPriority = {
  Fatal: 2,
  Error: 3,
  Warn: 4,
  Info: 6,
  Debug: 7,
  Trace: 7,
  All: 7,
  None: 7,
} satisfies Record<LogLevel.LogLevel, number>;

// logfmt lines on stderr with a syslog `<N>` prefix, which journald turns into the entry's
// priority, so `journalctl --user -u hydatos-shell -p err` shows only errors.
const journalLogger = Logger.withConsoleError(
  Logger.make(
    (options) => `<${syslogPriority[options.logLevel]}>${Logger.formatLogFmt.log(options)}`,
  ),
);

Atom.runtime.addGlobalLayer(Logger.layer([journalLogger]));

/** Node's file system, paths and child processes, for every runtime's services. */
export const nodePlatformLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
);

const shellLayer = Layer.mergeAll(
  AppUsage.layer,
  Audio.layer,
  Authenticator.layer,
  Battery.layer,
  Bluetooth.layer,
  Brightness.layer,
  DarkStyle.layer,
  IdleMonitor.layer,
  InstalledApps.layer,
  KeyboardBacklight.layer,
  Launcher.layer,
  Media.layer,
  Monitors.layer,
  Network.layer,
  NotificationCenter.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(Notifications.layer, DoNotDisturb.layer)),
  ),
  Polkit.layer,
  PowerProfiles.layer,
  SessionLock.layer,
  Settings.layer,
  SystemUpdate.layer,
  Tailscale.layer,
  TimeZone.layer,
  Tray.layer,
).pipe(Layer.provideMerge(Logind.layer), Layer.provideMerge(nodePlatformLayer));

/** The one runtime every atom runs its services on. Lasts the whole session. */
export const shellRuntime = Atom.runtime(shellLayer).pipe(Atom.keepAlive);
