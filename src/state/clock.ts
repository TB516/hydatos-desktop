import { Clock, DateTime, Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";

const nextMinute = Effect.gen(function* () {
  const millis = yield* Clock.currentTimeMillis;
  yield* Effect.sleep(60_000 - (millis % 60_000));
  return yield* DateTime.now;
});

/**
 * The current time, updated at the start of every minute. Time comes from Effect's Clock,
 * which reads `Date.now()` and waits with `setTimeout`, so Vitest's fake timers drive it.
 */
export const currentTime = Atom.make(
  Stream.concat(Stream.fromEffect(DateTime.now), Stream.fromEffectRepeat(nextMinute)),
);

/** Formats a time for the bar in the local time zone, such as "3:07 PM". */
export function formatClockTime(time: DateTime.DateTime): string {
  return DateTime.formatLocal(time, { hour: "numeric", minute: "2-digit", hourCycle: "h12" });
}

/** Formats a date for the bar in the local time zone, such as "Nov 20". */
export function formatClockDate(time: DateTime.DateTime): string {
  return DateTime.formatLocal(time, { month: "short", day: "numeric" });
}
