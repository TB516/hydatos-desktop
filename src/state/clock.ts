import { DateTime, Schedule, Stream } from "effect";
import { TimeZone } from "../services/timezone.ts";
import { shellRuntime } from "./runtime.ts";

const minuteTicks = Stream.fromEffect(DateTime.now).pipe(Stream.repeat(Schedule.cron("* * * * *")));

/**
 * The current time in the system's active time zone, updated at the start of every minute and
 * immediately when the time zone changes. Time comes from Effect's Clock, so Vitest's fake
 * timers drive it in tests.
 */
export const zonedTime = Stream.zipLatestWith(
  minuteTicks,
  Stream.unwrap(TimeZone.useSync((service) => service.changes)),
  (utc, zone) => DateTime.setZone(utc, zone),
);

/** `zonedTime` on the shell's runtime. */
export const currentTime = shellRuntime.atom(zonedTime);

/** Formats a zoned time for the bar, such as "3:07 PM". */
export function formatClockTime(time: DateTime.Zoned): string {
  return DateTime.format(time, { hour: "numeric", minute: "2-digit", hourCycle: "h12" });
}

/** Formats a zoned date for the bar, such as "Nov 20". */
export function formatClockDate(time: DateTime.Zoned): string {
  return DateTime.format(time, { month: "short", day: "numeric" });
}

/** Formats a zoned date and time for the top of the lock and login screens, such as "Nov 20  3:07 PM". */
export function formatDateAndTime(time: DateTime.Zoned): string {
  return `${formatClockDate(time)}\u2003${formatClockTime(time)}`;
}
