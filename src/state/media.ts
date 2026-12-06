import { Effect, Stream } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import { Media } from "../services/media/media.ts";
import type { MediaPlaybackStatus, MediaPlayer } from "../services/media/media.ts";
import { shellRuntime } from "./runtime.ts";

export type { MediaPlaybackStatus, MediaPlayer };

/**
 * The media players worth showing, playing ones first and then the most recently played,
 * updated as players come, go and change track. The first one is the one media keys control.
 */
export const mediaPlayers = shellRuntime.atom(
  Stream.unwrap(Media.useSync((media) => media.players)),
);

// Each control runs to the end, so a click on one player doesn't cancel another's.

/** Plays or pauses one player. Failures go to the journal. */
export const playPauseMedia = shellRuntime.fn(
  Effect.fn("playPauseMedia")(function* (busName: string) {
    const media = yield* Media;
    yield* media.playPause(busName);
  }),
  { concurrent: true },
);

/** Skips one player to its next track. Failures go to the journal. */
export const nextMediaTrack = shellRuntime.fn(
  Effect.fn("nextMediaTrack")(function* (busName: string) {
    const media = yield* Media;
    yield* media.next(busName);
  }),
  { concurrent: true },
);

/** Takes one player back to its previous track. Failures go to the journal. */
export const previousMediaTrack = shellRuntime.fn(
  Effect.fn("previousMediaTrack")(function* (busName: string) {
    const media = yield* Media;
    yield* media.previous(busName);
  }),
  { concurrent: true },
);

/** Brings one player's window to the front. Failures go to the journal. */
export const raiseMediaPlayer = shellRuntime.fn(
  Effect.fn("raiseMediaPlayer")(function* (busName: string) {
    const media = yield* Media;
    yield* media.raise(busName);
  }),
  { concurrent: true },
);

/** Runs `control` on the player the media keys control, or nothing while there's none. */
function onActivePlayer(
  name: string,
  control: (media: Media["Service"], busName: string) => Effect.Effect<void>,
) {
  return Effect.fn(name)(function* (_: void, get: Atom.FnContext) {
    const [active] = yield* get.result(mediaPlayers);

    if (active === undefined) {
      return;
    }

    yield* control(yield* Media, active.busName);
  });
}

/** The play/pause media key: plays or pauses the playing or most recently played player. */
export const mediaPlayPause = shellRuntime.fn(
  onActivePlayer("mediaPlayPause", (media, busName) => media.playPause(busName)),
  { concurrent: true },
);

/** The next-track media key, for the playing or most recently played player. */
export const mediaNext = shellRuntime.fn(
  onActivePlayer("mediaNext", (media, busName) => media.next(busName)),
  { concurrent: true },
);

/** The previous-track media key, for the playing or most recently played player. */
export const mediaPrevious = shellRuntime.fn(
  onActivePlayer("mediaPrevious", (media, busName) => media.previous(busName)),
  { concurrent: true },
);
