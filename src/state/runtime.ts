import { Layer, Logger, type LogLevel } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { Launcher } from "../services/launcher.ts";
import { Monitors } from "../services/monitors.ts";
import { Notifications } from "../services/notifications.ts";
import { TimeZone } from "../services/timezone.ts";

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

/** The one runtime every atom runs its services on. Lasts the whole session. */
export const shellRuntime = Atom.runtime(
  Layer.mergeAll(Launcher.layer, Monitors.layer, Notifications.layer, TimeZone.layer),
).pipe(Atom.keepAlive);
