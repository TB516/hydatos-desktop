import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { shellRuntime } from "./runtime.ts";

const OSD_TIMEOUT_MS = 1_500;

/** Contents of the on-screen display pill (volume, brightness, or mute indicator). */
export type OsdState = {
  readonly iconName: string;
  /** Fraction from 0 to 1 (pass 0 for muted volume so the pill keeps its width), or omitted for non-level toggles. */
  readonly level?: number | undefined;
};

/** The currently visible OSD pill, or null when hidden. */
export const osdState = Atom.make<OsdState | null>(null);

/** True while Quick Settings is open so slider drags don't pop up a duplicate OSD. */
export const quickSettingsOpen = Atom.make(false);

/**
 * Displays an OSD pill for 1.5 seconds unless Quick Settings is open. Calling again while visible
 * replaces the pill and restarts the hide timer. Kept alive because other actions set it without
 * mounting it, and an unmounted run would be interrupted before it hides the pill.
 */
export const showOsd = shellRuntime
  .fn(
    Effect.fn("showOsd")(function* (next: OsdState, get: Atom.FnContext) {
      if (get(quickSettingsOpen)) {
        return;
      }

      get.set(osdState, clampLevel(next));
      yield* Effect.sleep(OSD_TIMEOUT_MS);
      get.set(osdState, null);
    }),
  )
  .pipe(Atom.keepAlive);

function clampLevel(state: OsdState): OsdState {
  if (state.level === undefined) {
    return state;
  }

  return {
    ...state,
    level: Math.min(1, Math.max(0, state.level)),
  };
}
