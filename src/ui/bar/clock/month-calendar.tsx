import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkLabel } from "@gtkx/jsx/gtk";
import { DateTime } from "effect";
import { useState } from "react";
import { theme } from "../../theme.ts";
import { type CalendarDay, localWeekLayout, monthWeeks } from "./calendar.ts";

const weekLayout = localWeekLayout();

const monthTitle = css`
  font-weight: bold;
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

/**
 * A GNOME-style month calendar that opens on today's month. The week starts on the
 * locale's first weekday.
 */
export function MonthCalendar(props: { today: DateTime.Utc }) {
  const [shownMonth, setShownMonth] = useState(() => DateTime.startOf(props.today, "month"));
  const weeks = monthWeeks(shownMonth, weekLayout);

  // Like GNOME, the year only shows when it isn't this year.
  const isThisYear =
    DateTime.getPartUtc(shownMonth, "year") === DateTime.getPartUtc(props.today, "year");
  const title = DateTime.formatUtc(
    shownMonth,
    isThisYear ? { month: "long" } : { month: "long", year: "numeric" },
  );

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} cssClasses={["hydatos-calendar"]}>
      <GtkBox marginBottom={6}>
        <GtkButton
          iconName="pan-start-symbolic"
          accessibleLabel="Previous month"
          tooltipText="Previous month"
          cssClasses={["flat", "circular"]}
          onClicked={() => setShownMonth((month) => DateTime.add(month, { months: -1 }))}
        />
        <GtkLabel label={title} hexpand cssClasses={[monthTitle]} />
        <GtkButton
          iconName="pan-end-symbolic"
          accessibleLabel="Next month"
          tooltipText="Next month"
          cssClasses={["flat", "circular"]}
          onClicked={() => setShownMonth((month) => DateTime.add(month, { months: 1 }))}
        />
      </GtkBox>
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
        <GtkBox key={DateTime.toEpochMillis(week[0]?.date ?? shownMonth)} homogeneous>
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
