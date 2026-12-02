import * as Gdk from "@gtkx/gi/gdk";
import { Cause, Effect, Schema } from "effect";

/** A wallpaper image couldn't be read or decoded. */
class WallpaperUnavailable extends Schema.TaggedError<
  WallpaperUnavailable,
  { readonly brand: unique symbol }
>()("WallpaperUnavailable", {
  path: Schema.String,
  message: Schema.String,
}) {}

/**
 * The image at `path` as a texture, or null when it's missing, unreadable or not an image, which
 * is logged as a warning.
 */
export const loadWallpaperTexture = Effect.fnUntraced(
  function* (path: string) {
    return yield* Effect.try({
      try: () => Gdk.Texture.newFromFilename(path),
      catch: (error) =>
        new WallpaperUnavailable({
          path,
          message: error instanceof Error ? error.message : String(error),
        }),
    });
  },
  Effect.catch((error) =>
    Effect.logWarning("Can't show the wallpaper", Cause.fail(error)).pipe(
      Effect.annotateLogs({ path: error.path }),
      Effect.as(null),
    ),
  ),
);
