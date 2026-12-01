import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import { Cache, Cause, Effect, Exit, Schema, Stream } from "effect";
import { HttpClient } from "effect/http";
import { type ArtSource, artSource } from "./parse.ts";

/** How many tracks' art stays loaded, so metadata ticks and players sharing art don't reload. */
const CACHE_CAPACITY = 16;
/** How long a URL that failed to load waits before it's tried again. */
const RETRY_FAILED_AFTER = "1 minute";
const FETCH_TIMEOUT = "5 seconds";
/** The most art the shell downloads or decodes from a `data:` URL, in bytes. */
export const MAX_ART_BYTES = 2 * 1024 * 1024;

/** A track's art couldn't be read, downloaded or decoded. */
class ArtUnavailable extends Schema.TaggedError<
  ArtUnavailable,
  { readonly brand: unique symbol }
>()("ArtUnavailable", {
  message: Schema.String,
}) {}

function decode(source: Exclude<ArtSource, { readonly kind: "remote" }>) {
  if (source.kind === "bytes" && source.bytes.length > MAX_ART_BYTES) {
    return Effect.fail(new ArtUnavailable({ message: "The art is too large" }));
  }

  return Effect.try({
    try: () =>
      source.kind === "file"
        ? Gdk.Texture.newFromFilename(source.path)
        : Gdk.Texture.newFromBytes(new GLib.Bytes(source.bytes)),
    catch: (error) =>
      new ArtUnavailable({ message: error instanceof Error ? error.message : String(error) }),
  });
}

/** Downloads `url` within `FETCH_TIMEOUT`, giving up once it passes `MAX_ART_BYTES`. */
const download = Effect.fnUntraced(function* (url: string) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const response = yield* client.get(url);
  const chunks: Array<Uint8Array> = [];
  let size = 0;

  yield* response.stream.pipe(
    Stream.runForEach((chunk) => {
      size += chunk.length;
      chunks.push(chunk);

      return size > MAX_ART_BYTES
        ? Effect.fail(new ArtUnavailable({ message: "The art is too large" }))
        : Effect.void;
    }),
  );

  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  return bytes;
}, Effect.timeout(FETCH_TIMEOUT));

/** The art at `artUrl` as a texture, or null when it can't be loaded. */
const loadArt = Effect.fnUntraced(
  function* (artUrl: string) {
    const source = artSource(artUrl);

    if (source === null) {
      return null;
    }

    if (source.kind !== "remote") {
      return yield* decode(source);
    }

    const bytes = yield* download(source.url);
    return yield* decode({ kind: "bytes", bytes });
  },
  Effect.catch((error) =>
    Effect.logDebug("A track's art is unavailable", Cause.fail(error)).pipe(Effect.as(null)),
  ),
  // A GTKX binding that throws is a defect, which shouldn't take the player's card with it.
  Effect.catchDefect((defect) =>
    Effect.logWarning("A track's art is unavailable", Cause.die(defect)).pipe(Effect.as(null)),
  ),
);

/**
 * Loads tracks' art from `mpris:artUrl`, keeping the last few in a cache. Art that fails to load
 * reads as null, and is tried again a minute later.
 */
export const makeArtLoader = Effect.fnUntraced(function* () {
  const cache = yield* Cache.makeWith(loadArt, {
    capacity: CACHE_CAPACITY,
    timeToLive: (exit) =>
      Exit.isSuccess(exit) && exit.value === null ? RETRY_FAILED_AFTER : "Infinity",
  });

  return (artUrl: string): Effect.Effect<Gdk.Texture | null> => Cache.get(cache, artUrl);
});
