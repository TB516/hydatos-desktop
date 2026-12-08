import * as Gdk from "@gtkx/gi/gdk";
import * as GdkPixbuf from "@gtkx/gi/gdkpixbuf";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Effect, Schema } from "effect";

/** A wallpaper image couldn't be read or decoded. */
class WallpaperUnavailable extends Schema.TaggedError<
  WallpaperUnavailable,
  { readonly brand: unique symbol }
>()("WallpaperUnavailable", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * Reads and decodes the image at `path` on GIO's worker threads, so a big wallpaper never holds
 * up the main loop. Interrupting it cancels the read and the decode.
 */
async function decodeImage(path: string, signal: AbortSignal): Promise<Gdk.Texture | null> {
  const cancellable = new Gio.Cancellable();
  const cancel = () => cancellable.cancel();
  signal.addEventListener("abort", cancel, { once: true });

  let stream: Gio.FileInputStream | null = null;

  try {
    stream = await Gio.File.newForPath(path).readAsync(GLib.PRIORITY_DEFAULT, cancellable);
    const decoded = await GdkPixbuf.Pixbuf.newFromStreamAsync(stream, cancellable);

    if (decoded === null) {
      return null;
    }

    const pixbuf = decoded.applyEmbeddedOrientation() ?? decoded;

    // GdkPixbuf's pixels are never premultiplied. `Gdk.Texture.newForPixbuf` is deprecated.
    return Gdk.MemoryTexture.new(
      pixbuf.getWidth(),
      pixbuf.getHeight(),
      pixbuf.getHasAlpha() ? Gdk.MemoryFormat.R8G8B8A8 : Gdk.MemoryFormat.R8G8B8,
      pixbuf.readPixelBytes(),
      pixbuf.getRowstride(),
    );
  } finally {
    signal.removeEventListener("abort", cancel);

    if (stream !== null) {
      try {
        stream.close(null);
      } catch {
        // Best-effort FD cleanup; the decode result or error is already decided.
      }
    }
  }
}

/**
 * The image at `path` as a texture, or null when it's missing, unreadable or not an image, which
 * is logged as a warning. It's decoded off the main thread.
 */
export const loadWallpaperTexture = Effect.fnUntraced(
  function* (path: string) {
    const texture = yield* Effect.tryPromise({
      try: (signal) => decodeImage(path, signal),
      catch: (cause) => new WallpaperUnavailable({ path, cause }),
    });

    if (texture === null) {
      return yield* new WallpaperUnavailable({ path, cause: "Not an image" });
    }

    return texture;
  },
  Effect.catch((error) =>
    Effect.logWarning("Can't show the wallpaper", Cause.fail(error)).pipe(
      Effect.annotateLogs({ path: error.path }),
      Effect.as(null),
    ),
  ),
);
