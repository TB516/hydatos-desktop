import { DateTime } from "effect";

/** One cell of a month grid. Dates are calendar days, held as midnight UTC. */
export type CalendarDay = {
  readonly date: DateTime.Utc;
  readonly isInMonth: boolean;
  readonly isWeekend: boolean;
};

/** The locale's week, with days numbered 1 (Monday) to 7 (Sunday) as `Intl` numbers them. */
export type WeekLayout = {
  readonly firstDay: number;
  readonly weekend: ReadonlyArray<number>;
};

/** The week layout of the user's locale, such as Sunday first in the US. */
export function localWeekLayout(): WeekLayout {
  const locale = new Intl.DateTimeFormat().resolvedOptions().locale;
  const { firstDay, weekend } = new Intl.Locale(locale).getWeekInfo();
  return { firstDay, weekend };
}

/** The local calendar day of a moment, as midnight UTC. */
export function localDay(time: DateTime.DateTime): DateTime.Utc {
  const parts = DateTime.toParts(DateTime.setZone(time, DateTime.zoneMakeLocal()));
  return DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: parts.day });
}

/**
 * The weeks shown for the month containing `day`: always six, starting on the locale's first
 * weekday, padded with days from the months either side so the grid keeps its height. Like
 * GNOME's, it always opens with at least one day of the previous month.
 */
export function monthWeeks(
  day: DateTime.Utc,
  week: WeekLayout,
): ReadonlyArray<ReadonlyArray<CalendarDay>> {
  const firstOfMonth = DateTime.startOf(day, "month");
  const month = DateTime.toPartsUtc(firstOfMonth).month;
  const daysBeforeMonth = (isoWeekday(firstOfMonth) - week.firstDay + 7) % 7 || 7;
  const gridStart = DateTime.add(firstOfMonth, { days: -daysBeforeMonth });

  return Array.from({ length: 6 }, (_, weekIndex) =>
    Array.from({ length: 7 }, (_, dayIndex) => {
      const date = DateTime.add(gridStart, { days: weekIndex * 7 + dayIndex });
      return {
        date,
        isInMonth: DateTime.toPartsUtc(date).month === month,
        isWeekend: week.weekend.includes(isoWeekday(date)),
      };
    }),
  );
}

function isoWeekday(date: DateTime.Utc): number {
  return DateTime.toPartsUtc(date).weekDay || 7;
}
