import { useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkImage, GtkLabel, GtkMenuButton, GtkSeparator } from "@gtkx/jsx/gtk";
import { DateTime } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { currentTime, formatClockDate, formatClockTime } from "../../../state/clock.ts";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { theme } from "../../theme.ts";
import { localDay } from "./calendar.ts";
import { MonthCalendar } from "./month-calendar.tsx";

// Same-width digits, so the bar doesn't shift as the minutes change.
const clockLabel = css`
  font-feature-settings: "tnum";
`;

const weekdayLabel = css`
  color: ${theme.dimFg};
  font-weight: bold;
`;

const dateLabel = css`
  font-size: 1.364em;
  font-weight: 800;
`;

const placeholder = css`
  color: ${theme.dimFg};
  font-size: 1.364em;
  font-weight: bold;
`;

/** The bar's clock. Clicking it opens the clock panel, like GNOME's date menu. */
export function ClockButton() {
  const time = useAtomValue(currentTime);
  const [isOpen, setIsOpen] = useState(false);

  if (!AsyncResult.isSuccess(time)) {
    return <GtkMenuButton hasFrame={false} />;
  }

  const date = DateTime.formatLocal(time.value, { dateStyle: "long" });

  return (
    <GtkMenuButton
      hasFrame={false}
      active={isOpen}
      onNotifyActive={setIsOpen}
      popover={
        <BarDropdown size="panel" name="hydatos-clock-panel">
          {/* A fresh panel on each opening and each new day, so it always opens on today. */}
          <ClockPanel key={isOpen ? date : "closed"} time={time.value} date={date} />
        </BarDropdown>
      }
    >
      {/* An em space between date and time, like GNOME's clock. */}
      <GtkLabel
        label={`${formatClockDate(time.value)}\u2003${formatClockTime(time.value)}`}
        cssClasses={[clockLabel]}
      />
    </GtkMenuButton>
  );
}

function ClockPanel(props: { time: DateTime.DateTime; date: string }) {
  return (
    <GtkBox>
      {/* Notifications and media controls replace the placeholder in milestone 3. */}
      <GtkBox
        orientation={Gtk.Orientation.VERTICAL}
        spacing={12}
        widthRequest={400}
        valign={Gtk.Align.CENTER}
        cssClasses={[placeholder]}
      >
        <GtkImage iconName="preferences-system-notifications-symbolic" pixelSize={64} />
        <GtkLabel label="No Notifications" />
      </GtkBox>
      <GtkSeparator orientation={Gtk.Orientation.VERTICAL} marginTop={6} marginBottom={6} />
      <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={6} marginStart={12}>
        <GtkBox orientation={Gtk.Orientation.VERTICAL} marginStart={9} marginTop={9}>
          <GtkLabel
            label={DateTime.formatLocal(props.time, { weekday: "long" })}
            cssClasses={[weekdayLabel]}
            xalign={0}
          />
          <GtkLabel label={props.date} cssClasses={[dateLabel]} xalign={0} />
        </GtkBox>
        <MonthCalendar today={localDay(props.time)} />
      </GtkBox>
    </GtkBox>
  );
}
