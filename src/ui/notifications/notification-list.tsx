import { useAtomSet } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkScrolledWindow, GtkSwitch } from "@gtkx/jsx/gtk";
import { useRef } from "react";
import {
  clearNotifications,
  type NotificationCenterState,
  setDoNotDisturb,
} from "../../state/notifications.ts";
import { theme } from "../theme.ts";
import { NotificationCard } from "./notification-card.tsx";

/** Tall enough for a few notifications, and short enough to sit beside the calendar. */
const LIST_HEIGHT = 320;

const emptyState = css`
  color: ${theme.dimFg};
  font-size: 1.364em;
  font-weight: bold;
`;

const footer = css`
  padding: 0 6px;
`;

const clearButton = css`
  min-height: 32px;
  padding: 0 16px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);
`;

const clearInteractive = css`
  &:hover,
  &:focus-visible {
    background-color: alpha(${theme.cardFg}, 0.2);
  }
`;

const clearDisabled = css`
  opacity: 0.45;
`;

/**
 * The clock panel's notifications, newest first, with the Do Not Disturb switch and a Clear
 * button below them. Without notifications, it says so. Ages count up to `now`.
 */
export function NotificationList(props: { state: NotificationCenterState; now: number }) {
  const setDnd = useAtomSet(setDoNotDisturb);
  const clear = useAtomSet(clearNotifications);
  const dndSwitchRef = useRef<Gtk.Switch | null>(null);
  const { notifications, doNotDisturb } = props.state;
  const hasNotifications = notifications.length > 0;

  // Keeps keyboard focus inside the popover when the last card is dismissed, so Escape still closes
  // it instead of letting focus fall back to the bar's menu button.
  const keepFocusInside = () => {
    if (notifications.length <= 1) {
      dndSwitchRef.current?.grabFocus();
    }
  };

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={12} vexpand>
      {!hasNotifications ? (
        <GtkBox
          orientation={Gtk.Orientation.VERTICAL}
          spacing={12}
          vexpand
          valign={Gtk.Align.CENTER}
          cssClasses={[emptyState]}
        >
          <GtkImage iconName="preferences-system-notifications-symbolic" pixelSize={64} />
          <GtkLabel label="No Notifications" />
        </GtkBox>
      ) : (
        <GtkScrolledWindow
          hscrollbarPolicy={Gtk.PolicyType.NEVER}
          minContentHeight={LIST_HEIGHT}
          maxContentHeight={LIST_HEIGHT}
          vexpand
          cssClasses={["hydatos-notification-list"]}
        >
          <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={6}>
            {notifications.map((notification) => (
              <NotificationCard
                key={notification.id}
                notification={notification}
                variant="listed"
                now={props.now}
                onBeforeRemove={keepFocusInside}
              />
            ))}
          </GtkBox>
        </GtkScrolledWindow>
      )}
      <GtkBox spacing={12} cssClasses={[footer]}>
        <GtkLabel label="Do Not Disturb" />
        <GtkSwitch
          ref={dndSwitchRef}
          active={doNotDisturb}
          accessibleLabel="Do Not Disturb"
          valign={Gtk.Align.CENTER}
          onStateSet={(enabled) => {
            setDnd(enabled);
            return false;
          }}
        />
        {/* Stays sensitive and toggles focusable/canTarget instead, so clicking Clear doesn't boot
            keyboard focus out of the popover and break Escape. */}
        <GtkButton
          label="Clear"
          hexpand
          halign={Gtk.Align.END}
          focusable={hasNotifications}
          canTarget={hasNotifications}
          cssClasses={cx("flat", clearButton, hasNotifications ? clearInteractive : clearDisabled)}
          onClicked={() => clear()}
        />
      </GtkBox>
    </GtkBox>
  );
}
