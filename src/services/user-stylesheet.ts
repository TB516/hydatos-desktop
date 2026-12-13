import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { Cause, Duration, Effect, Queue, Schema, Stream } from "effect";
import { connectScoped } from "./gobject.ts";

/** How long to wait before watching again after a watch fails, like on an unreadable folder. */
const WATCH_RETRY_TIME = Duration.seconds(10);

/** Reading or watching the user stylesheet failed. */
class StylesheetError extends Schema.TaggedError<
  StylesheetError,
  { readonly brand: unique symbol }
>()("StylesheetError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

/** The user's stylesheet, `~/.config/hydatos-shell/style.css` unless XDG says otherwise. */
export const userStylesheetPath = GLib.buildFilenamev([
  GLib.getUserConfigDir(),
  "hydatos-shell",
  "style.css",
]);

/**
 * Applies the stylesheet at `path` over the shell's own styles, then reapplies it whenever the
 * file changes, until interrupted. A missing file (or missing parent folder) applies nothing
 * until it appears, and mistakes in it are logged as warnings.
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

  const load = Effect.try({
    try: () => {
      if (file.queryExists(null)) {
        provider.loadFromFile(file);
      } else {
        provider.loadFromString("");
      }
    },
    catch: (cause) => new StylesheetError({ path, cause }),
  }).pipe(
    Effect.catchTag("StylesheetError", (error) =>
      Effect.logWarning("Can't load the user stylesheet", Cause.fail(error)),
    ),
  );

  yield* load;
  yield* fileChanges(file).pipe(Stream.runForEach(() => load));
}, Effect.scoped);

function isDirectory(target: Gio.File): boolean {
  return target.queryFileType(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.DIRECTORY;
}

/**
 * Ticks whenever `file` may have changed, until interrupted. Watches its parent folder so
 * editors that save by atomic rename still trigger a reload, and falls back to the nearest
 * existing ancestor while the parent folder does not exist yet (or after it is removed).
 */
function fileChanges(file: Gio.File): Stream.Stream<void> {
  const parent = file.getParent();

  if (parent === null) {
    return Stream.empty;
  }

  const watchOnce = Stream.suspend(() => {
    if (isDirectory(parent)) {
      return directoryTicks(parent, file).pipe(Stream.takeUntil(() => !isDirectory(parent)));
    }

    let ancestor = parent.getParent();
    let next = parent;

    while (ancestor !== null && !isDirectory(ancestor)) {
      next = ancestor;
      ancestor = ancestor.getParent();
    }

    if (ancestor === null) {
      return Stream.fromEffectDrain(Effect.sleep(WATCH_RETRY_TIME));
    }

    const watched = ancestor;
    const child = next;

    return directoryTicks(watched, child).pipe(
      Stream.filter(() => isDirectory(child) || !isDirectory(watched)),
      Stream.take(1),
      Stream.drain,
    );
  });

  return watchOnce.pipe(
    Stream.catchTag("StylesheetError", (error) =>
      Stream.fromEffectDrain(
        Effect.logWarning(
          "Can't watch the user stylesheet, trying again soon",
          Cause.fail(error),
        ).pipe(Effect.andThen(Effect.sleep(WATCH_RETRY_TIME))),
      ),
    ),
    Stream.forever,
  );
}

/**
 * Ticks once the monitor on `directory` is in place, then whenever `target` or `directory`
 * itself changes. Partial `CHANGED` events are skipped because editors follow them with
 * `CHANGES_DONE_HINT`.
 */
function directoryTicks(
  directory: Gio.File,
  target: Gio.File,
): Stream.Stream<void, StylesheetError> {
  return Stream.callback<void, StylesheetError>(
    (queue) =>
      Effect.gen(function* () {
        const monitor = yield* Effect.try({
          try: () => directory.monitorDirectory(Gio.FileMonitorFlags.WATCH_MOVES, null),
          catch: (cause) => new StylesheetError({ path: directory.getPath() ?? "", cause }),
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => monitor.cancel()));

        yield* connectScoped(monitor, () =>
          monitor.connect("changed", (changedFile, otherFile, event) => {
            if (event === Gio.FileMonitorEvent.CHANGED) {
              return;
            }

            if (
              changedFile.equal(target) ||
              (otherFile !== null && otherFile.equal(target)) ||
              changedFile.equal(directory)
            ) {
              Queue.offerUnsafe(queue, undefined);
            }
          }),
        );

        // Tick once the monitor is attached so changes made just before watching aren't missed.
        Queue.offerUnsafe(queue, undefined);
      }),
    { bufferSize: 1, strategy: "sliding" },
  ).pipe(Stream.tap(() => Effect.yieldNow));
}

/** The provider's parsing errors, with their place in the file. */
function parsingErrors(provider: Gtk.CssProvider): Stream.Stream<string> {
  return Stream.callback<string>((queue) =>
    connectScoped(provider, () =>
      provider.connect("parsing-error", (section, error) => {
        Queue.offerUnsafe(queue, `${section.toString()}: ${error.message}`);
      }),
    ),
  );
}
