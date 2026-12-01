import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkMenuButton, GtkSeparator } from "@gtkx/jsx/gtk";
import { DateTime } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";
import { currentTime, formatClockDate, formatClockTime } from "../../../state/clock.ts";
import {
  type NotificationCenterState,
  notificationState,
  setNotificationsPanelOpen,
} from "../../../state/notifications.ts";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { MediaControls } from "../../media/media-controls.tsx";
import { NotificationList } from "../../notifications/notification-list.tsx";
import { theme } from "../../theme.ts";
import { type CalendarView, localDay } from "./calendar.ts";
import { MonthCalendar } from "./month-calendar.tsx";

// Same-width digits, so the bar doesn't shift as the minutes change.
const clockLabel = css`
  font-feature-settings: "tnum";
`;

// The weekday and date over the calendar. Padded rather than spaced, so it doesn't move when it
// turns into a button.
const dateHeader = css`
  min-height: 0;
  padding: 6px 9px;
  border-radius: 12px;
`;

const dateHeaderButton = css`
  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

const weekdayLabel = css`
  color: ${theme.dimFg};
  font-weight: bold;
`;

const dateLabel = css`
  font-size: 1.364em;
  font-weight: 800;
`;

// GNOME's unseen-notifications dot beside the clock. A box rather than an image, since an image
// sizes itself to an icon and blurs the dot's edge.
const unseenDot = css`
  min-width: 5px;
  min-height: 5px;
  border-radius: 999px;
  background-color: alpha(${theme.barFg}, 0.75);
`;

const noNotifications: NotificationCenterState = {
  notifications: [],
  banner: null,
  unseen: false,
  doNotDisturb: false,
};

/**
 * The bar's clock. Clicking it opens the clock panel, like GNOME's date menu. Beside the time, a
 * bell crossed out shows Do Not Disturb is on, or else a dot that there are unseen notifications.
 */
export function ClockButton() {
  const time = useAtomValue(currentTime);
  const notifications = AsyncResult.getOrElse(
    useAtomValue(notificationState),
    () => noNotifications,
  );
  const setPanelOpen = useAtomSet(setNotificationsPanelOpen);
  const [isOpen, setIsOpen] = useState(false);

  // Paired, so the count of open panels stays right however the panel goes away.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setPanelOpen(true);
    return () => setPanelOpen(false);
  }, [isOpen, setPanelOpen]);

  if (!AsyncResult.isSuccess(time)) {
    return <GtkMenuButton hasFrame={false} />;
  }

  const date = DateTime.format(time.value, { dateStyle: "long" });

  return (
    <GtkMenuButton
      hasFrame={false}
      active={isOpen}
      onNotifyActive={setIsOpen}
      popover={
        <BarDropdown size="panel" name="hydatos-clock-panel">
          {/* A fresh panel on each opening and each new day, so it always opens on today. */}
          <ClockPanel
            key={isOpen ? date : "closed"}
            time={time.value}
            date={date}
            notifications={notifications}
            onClose={() => setIsOpen(false)}
          />
        </BarDropdown>
      }
    >
      <GtkBox spacing={6}>
        {/* An em space between date and time, like GNOME's clock. */}
        <GtkLabel
          label={`${formatClockDate(time.value)}\u2003${formatClockTime(time.value)}`}
          cssClasses={[clockLabel]}
        />
        {notifications.doNotDisturb ? (
          <GtkImage
            iconName="notifications-disabled-symbolic"
            accessibleLabel="Do Not Disturb is on"
          />
        ) : (
          notifications.unseen &&
          notifications.notifications.length > 0 && (
            <GtkBox
              accessibleRole={Gtk.AccessibleRole.IMG}
              accessibleLabel="Unseen notifications"
              valign={Gtk.Align.CENTER}
              halign={Gtk.Align.CENTER}
              cssClasses={[unseenDot]}
            />
          )
        )}
      </GtkBox>
    </GtkMenuButton>
  );
}

function ClockPanel(props: {
  time: DateTime.Zoned;
  date: string;
  notifications: NotificationCenterState;
  onClose: () => void;
}) {
  const today = localDay(props.time);
  const thisMonth = DateTime.startOf(today, "month");
  const [view, setView] = useState<CalendarView>("days");
  const [shownMonth, setShownMonth] = useState(thisMonth);
  const isShowingToday = view === "days" && DateTime.Equivalence(shownMonth, thisMonth);

  const header = (
    <GtkBox orientation={Gtk.Orientation.VERTICAL}>
      <GtkLabel
        label={DateTime.format(props.time, { weekday: "long" })}
        cssClasses={[weekdayLabel]}
        xalign={0}
      />
      <GtkLabel label={props.date} cssClasses={[dateLabel]} xalign={0} />
    </GtkBox>
  );

  return (
    <GtkBox>
      <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={12} widthRequest={400} marginEnd={12}>
        <NotificationList
          state={props.notifications}
          now={DateTime.toEpochMillis(props.time)}
          header={(keepFocusInside) => (
            <MediaControls onRaise={props.onClose} onFocusLeaving={keepFocusInside} />
          )}
        />
      </GtkBox>
      <GtkSeparator orientation={Gtk.Orientation.VERTICAL} marginTop={6} marginBottom={6} />
      <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={6} marginStart={12}>
        {/* Like GNOME's TodayButton, the button stays mounted and only becomes interactive once the
            calendar leaves today's month, so clicking it doesn't boot keyboard focus out of the
            popover and break Escape. */}
        <GtkButton
          marginTop={3}
          focusable={!isShowingToday}
          canTarget={!isShowingToday}
          tooltipText={isShowingToday ? undefined : "Return to today"}
          cssClasses={cx("flat", dateHeader, !isShowingToday && dateHeaderButton)}
          onClicked={() => {
            setView("days");
            setShownMonth(thisMonth);
          }}
        >
          {header}
        </GtkButton>
        <MonthCalendar
          today={today}
          view={view}
          shownMonth={shownMonth}
          onShow={(nextView, month) => {
            setView(nextView);
            setShownMonth(month);
          }}
        />
      </GtkBox>
    </GtkBox>
  );
}
