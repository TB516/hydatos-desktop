import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

/** The longest desktop windows wait on each other, like on a slow wallpaper, before fading in. */
export const REVEAL_DEADLINE_MS = 500;

const deadlineAtom = Atom.family((key: `${number}:${number}`) => {
  const [, ms] = key.split(":");
  return Atom.make(Effect.sleep(Number(ms)));
});

/**
 * Succeeds once a group of desktop windows that fade in together has waited as long as it may,
 * counted from when something first reads it. Keyed by group, so each new group waits afresh.
 */
export function revealDeadline(group: number, deadlineMs: number = REVEAL_DEADLINE_MS) {
  return deadlineAtom(`${group}:${deadlineMs}`);
}
