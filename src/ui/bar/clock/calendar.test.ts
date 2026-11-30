import { DateTime } from "effect";
import { expect, test } from "vitest";
import { decadeYears, monthWeeks } from "./calendar.ts";

const sundayFirst = { firstDay: 7, weekend: [6, 7] };
const mondayFirst = { firstDay: 1, weekend: [6, 7] };

function dayNumbers(weeks: ReturnType<typeof monthWeeks>) {
  return weeks.map((week) => week.map((day) => DateTime.toPartsUtc(day.date).day));
}

test("fills six weeks from the locale's first weekday", () => {
  const november = DateTime.makeUnsafe({ year: 2026, month: 11, day: 20 });

  expect(dayNumbers(monthWeeks(november, sundayFirst))).toEqual([
    [25, 26, 27, 28, 29, 30, 31],
    [1, 2, 3, 4, 5, 6, 7],
    [8, 9, 10, 11, 12, 13, 14],
    [15, 16, 17, 18, 19, 20, 21],
    [22, 23, 24, 25, 26, 27, 28],
    [29, 30, 1, 2, 3, 4, 5],
  ]);
  expect(dayNumbers(monthWeeks(november, mondayFirst))[0]).toEqual([26, 27, 28, 29, 30, 31, 1]);
});

test("marks the days outside the month and the weekend", () => {
  const november = DateTime.makeUnsafe({ year: 2026, month: 11, day: 1 });
  const [firstWeek] = monthWeeks(november, mondayFirst);

  expect(firstWeek?.map((day) => day.isInMonth)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
    true,
  ]);
  expect(firstWeek?.map((day) => day.isWeekend)).toEqual([
    false,
    false,
    false,
    false,
    false,
    true,
    true,
  ]);
});

test("pads the decade with a year either side", () => {
  const years = decadeYears(2026);

  expect(years.map((cell) => cell.year)).toEqual([
    2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030,
  ]);
  expect(years.filter((cell) => !cell.isInDecade).map((cell) => cell.year)).toEqual([2019, 2030]);
  expect(decadeYears(2030)[1]?.year).toBe(2030);
});
