import { DateTime, Schedule, Stream } from "effect";
import { TimeZone } from "../services/timezone.ts";
import { shellRuntime } from "./runtime.ts";

const minuteTicks = Stream.fromEffect(DateTime.now).pipe(Stream.repeat(Schedule.cron("* * * * *")));

/**
 * The current time in the system's active time zone, updated at the start of every minute and
 * immediately when the time zone changes. Time comes from Effect's Clock, so Vitest's fake
 * timers drive it in tests.
 */
export const currentTime = shellRuntime.atom(
  Stream.zipLatestWith(
    minuteTicks,
    Stream.unwrap(TimeZone.useSync((service) => service.changes)),
    (utc, zone) => DateTime.setZone(utc, zone),
  ),
);

/** Formats a zoned time for the bar, such as "3:07 PM". */
export function formatClockTime(time: DateTime.Zoned): string {
  return DateTime.format(time, { hour: "numeric", minute: "2-digit", hourCycle: "h12" });
}

/** Formats a zoned date for the bar, such as "Nov 20". */
export function formatClockDate(time: DateTime.Zoned): string {
  return DateTime.format(time, { month: "short", day: "numeric" });
}
