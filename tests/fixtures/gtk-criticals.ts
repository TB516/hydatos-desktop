// Failing a test on GTK criticals, for tests that drive the session lock.

import * as GLib from "@gtkx/gi/glib";
import { afterEach, beforeEach, expect } from "vitest";

// gtk4-session-lock 1.3 keeps a window it released, on unlock or when its monitor goes, in its list
// of lock surfaces until the window is finalized, which for a GTKX window waits on JavaScript's
// garbage collector, and for the lock screen's on React rendering again, since its last render
// still holds the window. Each new lock surface then looks that window up, which only logs this.
const staleLockWindowCritical = "gtk_native_get_surface: assertion 'GTK_IS_NATIVE (self)' failed";

// gtk4-session-lock sets no log domain, so its messages come under the default one, "".
const criticalDomains = ["Gtk", "Gdk", ""];

/**
 * Fails each test in the file that logs a GTK, GDK or gtk4-session-lock critical, other than the
 * one explained library critical. They mean the lock misused GTK or gtk4-session-lock, which on a
 * real compositor can end in a protocol error that disconnects the shell.
 */
export function failOnGtkCriticals() {
  let criticals: Array<string> = [];
  let handlers: Array<number> = [];

  beforeEach(() => {
    criticals = [];
    handlers = criticalDomains.map((domain) =>
      GLib.logSetHandler(
        domain,
        GLib.LogLevelFlags.LEVEL_CRITICAL,
        (logDomain, _level, message) => {
          if (message !== staleLockWindowCritical) {
            criticals.push(`${logDomain || "gtk4-session-lock"}: ${message}`);
          }
        },
      ),
    );
  });

  afterEach(() => {
    criticalDomains.forEach((domain, index) => {
      GLib.logRemoveHandler(domain, handlers[index] ?? 0);
    });
    expect(criticals).toEqual([]);
  });
}
