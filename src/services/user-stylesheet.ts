import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as Gtk from "@gtkx/gi/gtk";
import { Effect, Queue, Stream } from "effect";

/** The user's stylesheet, `~/.config/hydatos-shell/style.css` unless XDG says otherwise. */
export const userStylesheetPath = GLib.buildFilenamev([
  GLib.getUserConfigDir(),
  "hydatos-shell",
  "style.css",
]);

/**
 * Applies the stylesheet at `path` over the shell's own styles, then reapplies it whenever the
 * file changes, until interrupted. A missing file applies nothing, and mistakes in it are
 * logged as warnings.
 */
export const watchStylesheet = Effect.fn("watchStylesheet")(function* (path: string) {
  const display = Gdk.Display.getDefault();

  if (display === null) {
    return;
  }

  const file = Gio.File.newForPath(path);
  const provider = new Gtk.CssProvider();

  // User priority sits above the shell's own styles, so its rules always win.
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Gtk.StyleContext.addProviderForDisplay(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_USER),
    ),
    () => Effect.sync(() => Gtk.StyleContext.removeProviderForDisplay(display, provider)),
  );

  yield* parsingErrors(provider).pipe(
    Stream.runForEach((message) => Effect.logWarning("Mistake in the user stylesheet", message)),
    Effect.forkScoped,
  );

  const load = Effect.sync(() => {
    if (file.queryExists(null)) {
      provider.loadFromFile(file);
    } else {
      provider.loadFromString("");
    }
  });

  yield* load;
  yield* fileChanges(file).pipe(Stream.runForEach(() => load));
}, Effect.scoped);

/**
 * Each completed change to the file, including creating and deleting it. An editor writes a
 * file in pieces and then sends CHANGES_DONE_HINT, so the partial CHANGED events are skipped.
 */
function fileChanges(file: Gio.File): Stream.Stream<Gio.FileMonitorEvent> {
  return Stream.callback<Gio.FileMonitorEvent>((queue) =>
    Effect.gen(function* () {
      const monitor = file.monitorFile(Gio.FileMonitorFlags.WATCH_MOVES, null);
      const handlerId = monitor.connect("changed", (_file, _otherFile, event) => {
        Queue.offerUnsafe(queue, event);
      });

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          GObject.signalHandlerDisconnect(monitor, handlerId);
          monitor.cancel();
        }),
      );
    }),
  ).pipe(Stream.filter((event) => event !== Gio.FileMonitorEvent.CHANGED));
}

/** The provider's parsing errors, with their place in the file. */
function parsingErrors(provider: Gtk.CssProvider): Stream.Stream<string> {
  return Stream.callback<string>((queue) =>
    Effect.gen(function* () {
      const handlerId = provider.connect("parsing-error", (section, error) => {
        Queue.offerUnsafe(queue, `${section.toString()}: ${error.message}`);
      });

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => GObject.signalHandlerDisconnect(provider, handlerId)),
      );
    }),
  );
}
