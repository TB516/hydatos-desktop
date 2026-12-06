import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import {
  GtkBox,
  GtkButton,
  GtkEventControllerScroll,
  GtkLabel,
  GtkStack,
  GtkStackPage,
} from "@gtkx/jsx/gtk";
import { DateTime } from "effect";
import type { ReactElement } from "react";
import { theme } from "../../theme.ts";
import { decadeYears, localWeekLayout, monthWeeks } from "./calendar.ts";
import type { CalendarDay, CalendarView } from "./calendar.ts";

const weekLayout = localWeekLayout();

// Shared layout across all three views; keeping the same GtkButton mounted prevents keyboard focus
// from escaping the popover when zooming into the non-interactive decade title.
const titleBase = css`
  min-height: 0;
  padding: 4px 12px;
  border-radius: 999px;
  font-weight: bold;
`;

// Only lights up on hover while the title can zoom out further.
const titleInteractive = css`
  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

const weekdayHeading = css`
  margin-bottom: 4px;
  color: ${theme.dimFg};
  font-weight: bold;
`;

// GNOME's day cells: bold round cells, with plain numbers instead of GNOME's "01", "02".
const dayCell = css`
  min-width: 36px;
  min-height: 36px;
  margin: 2px;
  border-radius: 999px;
  font-weight: bold;
  font-feature-settings: "tnum";
`;

const weekendDay = css`
  color: ${theme.dimFg};
`;

const otherMonthDay = css`
  color: alpha(${theme.cardFg}, 0.5);
  font-weight: normal;
`;

const today = css`
  background-color: var(--accent-bg-color);
  color: var(--accent-fg-color);
`;

// The month and year cells: flat pills, lit on hover.
const pickerCell = css`
  min-height: 36px;
  margin: 2px 4px;
  border-radius: 999px;
  font-weight: bold;
  font-feature-settings: "tnum";

  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

const shownCell = css`
  background-color: alpha(${theme.cardFg}, 0.1);
`;

const currentCell = css`
  &,
  &:hover,
  &:focus-visible {
    background-color: var(--accent-bg-color);
    color: var(--accent-fg-color);
  }
`;

// How far the arrows and the scroll wheel move in each view, by direction (1 or -1).
const pageSteps = {
  days: (direction: 1 | -1) => ({ months: direction }),
  months: (direction: 1 | -1) => ({ years: direction }),
  years: (direction: 1 | -1) => ({ years: direction * 10 }),
};

const pageNames = { days: "month", months: "year", years: "decade" } as const;

/**
 * A GNOME-style month calendar. Clicking its title zooms out from days to months to years,
 * and picking a year or month zooms back in. The arrows and the scroll wheel page through the
 * current view. The week starts on the locale's first weekday.
 *
 * The parent holds the view and the shown month (the first of that month), so it can tell
 * when the calendar has left today's month.
 */
export function MonthCalendar(props: {
  today: DateTime.Utc;
  view: CalendarView;
  shownMonth: DateTime.Utc;
  onShow: (view: CalendarView, month: DateTime.Utc) => void;
}) {
  const { view, shownMonth, onShow } = props;
  const shownYear = DateTime.getPartUtc(shownMonth, "year");

  const page = (direction: 1 | -1) => {
    onShow(view, DateTime.add(shownMonth, pageSteps[view](direction)));
  };

  return (
    <GtkBox
      orientation={Gtk.Orientation.VERTICAL}
      cssClasses={["hydatos-calendar"]}
      controllers={[
        <GtkEventControllerScroll
          key="scroll"
          flags={Gtk.EventControllerScrollFlags.VERTICAL | Gtk.EventControllerScrollFlags.DISCRETE}
          onScroll={(_dx, dy) => {
            if (dy === 0) {
              return false;
            }

            page(dy > 0 ? 1 : -1);
            return true;
          }}
        />,
      ]}
    >
      <GtkBox marginBottom={6}>
        <GtkButton
          iconName="pan-start-symbolic"
          accessibleLabel={`Previous ${pageNames[view]}`}
          tooltipText={`Previous ${pageNames[view]}`}
          cssClasses={["flat", "circular"]}
          onClicked={() => page(-1)}
        />
        <GtkBox hexpand halign={Gtk.Align.CENTER}>
          <CalendarTitle {...props} shownYear={shownYear} />
        </GtkBox>
        <GtkButton
          iconName="pan-end-symbolic"
          accessibleLabel={`Next ${pageNames[view]}`}
          tooltipText={`Next ${pageNames[view]}`}
          cssClasses={["flat", "circular"]}
          onClicked={() => page(1)}
        />
      </GtkBox>
      {/* All three views share one size, so the panel doesn't resize as it zooms. */}
      <GtkStack
        visibleChildName={view}
        transitionType={Gtk.StackTransitionType.CROSSFADE}
        transitionDuration={150}
        hhomogeneous
        vhomogeneous
      >
        <GtkStackPage name="days">
          <DaysGrid today={props.today} shownMonth={shownMonth} />
        </GtkStackPage>
        <GtkStackPage name="months">
          <MonthsGrid
            today={props.today}
            shownMonth={shownMonth}
            onPick={(month) => onShow("days", month)}
          />
        </GtkStackPage>
        <GtkStackPage name="years">
          <YearsGrid
            today={props.today}
            shownYear={shownYear}
            onPick={(year) => onShow("months", DateTime.setPartsUtc(shownMonth, { year }))}
          />
        </GtkStackPage>
      </GtkStack>
    </GtkBox>
  );
}

function CalendarTitle(props: {
  today: DateTime.Utc;
  view: CalendarView;
  shownMonth: DateTime.Utc;
  shownYear: number;
  onShow: (view: CalendarView, month: DateTime.Utc) => void;
}) {
  const isInteractive = props.view !== "years";
  let label: string;
  let tooltipText: string | undefined;

  if (props.view === "days") {
    // Like GNOME, the year only shows when it isn't this year.
    const isThisYear = props.shownYear === DateTime.getPartUtc(props.today, "year");
    label = DateTime.formatUtc(
      props.shownMonth,
      isThisYear ? { month: "long" } : { month: "long", year: "numeric" },
    );
    tooltipText = "Choose month";
  } else if (props.view === "months") {
    label = String(props.shownYear);
    tooltipText = "Choose year";
  } else {
    const decadeStart = Math.floor(props.shownYear / 10) * 10;
    label = `${decadeStart} – ${decadeStart + 9}`;
  }

  return (
    <GtkButton
      label={label}
      focusable={isInteractive}
      canTarget={isInteractive}
      tooltipText={tooltipText}
      cssClasses={cx("flat", titleBase, isInteractive && titleInteractive)}
      onClicked={() => {
        if (props.view === "days") {
          props.onShow("months", props.shownMonth);
        } else if (props.view === "months") {
          props.onShow("years", props.shownMonth);
        }
      }}
    />
  );
}

function DaysGrid(props: { today: DateTime.Utc; shownMonth: DateTime.Utc }) {
  const weeks = monthWeeks(props.shownMonth, weekLayout);

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL}>
      <GtkBox homogeneous>
        {weeks[0]?.map((day) => (
          <GtkLabel
            key={DateTime.toEpochMillis(day.date)}
            label={DateTime.formatUtc(day.date, { weekday: "narrow" })}
            cssClasses={[weekdayHeading]}
          />
        ))}
      </GtkBox>
      {weeks.map((week) => (
        <GtkBox key={DateTime.toEpochMillis(week[0]?.date ?? props.shownMonth)} homogeneous>
          {week.map((day) => (
            <DayCell
              key={DateTime.toEpochMillis(day.date)}
              day={day}
              isToday={DateTime.Equivalence(day.date, props.today)}
            />
          ))}
        </GtkBox>
      ))}
    </GtkBox>
  );
}

function DayCell(props: { day: CalendarDay; isToday: boolean }) {
  return (
    <GtkLabel
      label={String(DateTime.getPartUtc(props.day.date, "day"))}
      halign={Gtk.Align.CENTER}
      // The plain class names are stable, for user stylesheets.
      cssClasses={cx(
        "day",
        dayCell,
        props.day.isWeekend && "weekend",
        props.day.isWeekend && weekendDay,
        !props.day.isInMonth && "other-month",
        !props.day.isInMonth && otherMonthDay,
        props.isToday && "today",
        props.isToday && today,
      )}
    />
  );
}

function MonthsGrid(props: {
  today: DateTime.Utc;
  shownMonth: DateTime.Utc;
  onPick: (month: DateTime.Utc) => void;
}) {
  const shownYear = DateTime.getPartUtc(props.shownMonth, "year");
  const shownMonthNumber = DateTime.getPartUtc(props.shownMonth, "month");
  const isThisYear = shownYear === DateTime.getPartUtc(props.today, "year");
  const thisMonthNumber = DateTime.getPartUtc(props.today, "month");
  const months = Array.from({ length: 12 }, (_, index) =>
    DateTime.makeUnsafe({ year: shownYear, month: index + 1, day: 1 }),
  );

  return (
    <PickerGrid
      cells={months.map((month, index) => {
        const isCurrent = isThisYear && index + 1 === thisMonthNumber;
        return (
          <GtkButton
            key={index}
            label={DateTime.formatUtc(month, { month: "short" })}
            valign={Gtk.Align.CENTER}
            cssClasses={cx(
              "flat",
              pickerCell,
              !isCurrent && index + 1 === shownMonthNumber && shownCell,
              isCurrent && currentCell,
            )}
            onClicked={() => props.onPick(month)}
          />
        );
      })}
    />
  );
}

function YearsGrid(props: {
  today: DateTime.Utc;
  shownYear: number;
  onPick: (year: number) => void;
}) {
  const thisYear = DateTime.getPartUtc(props.today, "year");

  return (
    <PickerGrid
      cells={decadeYears(props.shownYear).map((cell) => {
        const isCurrent = cell.year === thisYear;
        return (
          <GtkButton
            key={cell.year}
            label={String(cell.year)}
            valign={Gtk.Align.CENTER}
            cssClasses={cx(
              "flat",
              pickerCell,
              !cell.isInDecade && otherMonthDay,
              !isCurrent && cell.year === props.shownYear && shownCell,
              isCurrent && currentCell,
            )}
            onClicked={() => props.onPick(cell.year)}
          />
        );
      })}
    />
  );
}

// Lays out the twelve month or year cells in three columns.
function PickerGrid(props: { cells: ReadonlyArray<ReactElement> }) {
  const rows = [0, 3, 6, 9].map((start) => props.cells.slice(start, start + 3));

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} homogeneous vexpand>
      {rows.map((row, index) => (
        <GtkBox key={index} homogeneous>
          {row}
        </GtkBox>
      ))}
    </GtkBox>
  );
}
