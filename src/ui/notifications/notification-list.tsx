import { useAtomSet } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkScrolledWindow, GtkSwitch } from "@gtkx/jsx/gtk";
import { useCallback, useRef } from "react";
import { clearNotifications, setDoNotDisturb } from "../../state/notifications.ts";
import type { NotificationCenterState } from "../../state/notifications.ts";
import { MediaControls } from "../media/media-controls.tsx";
import { theme } from "../theme.ts";
import { NotificationCard } from "./notification-card.tsx";

/** Tall enough for a few cards, and short enough to keep the panel inside small screens. */
const LIST_HEIGHT = 360;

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
 * The clock panel's notifications, newest first, with optional media cards above them in the same
 * scroll area and the Do Not Disturb switch and Clear button pinned below. Without notifications,
 * it says so. Ages count up to `now`.
 */
export function NotificationList(props: {
  state: NotificationCenterState;
  now: number;
  onRaiseMedia: () => void;
}) {
  const setDnd = useAtomSet(setDoNotDisturb);
  const clear = useAtomSet(clearNotifications);
  const dndSwitchRef = useRef<Gtk.Switch | null>(null);
  const { notifications, doNotDisturb } = props.state;
  const hasNotifications = notifications.length > 0;

  // Moves focus to the stable DND switch when a focused card is about to unmount, so Escape still
  // closes the popover instead of letting focus fall back to the bar's menu button.
  const focusDndSwitch = useCallback(() => {
    dndSwitchRef.current?.grabFocus();
  }, []);

  const keepFocusOnLastDismiss = () => {
    if (notifications.length <= 1) {
      focusDndSwitch();
    }
  };

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={12} vexpand>
      <GtkScrolledWindow
        hscrollbarPolicy={Gtk.PolicyType.NEVER}
        minContentHeight={LIST_HEIGHT}
        maxContentHeight={LIST_HEIGHT}
        vexpand
        cssClasses={["hydatos-notification-list"]}
      >
        <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={12} vexpand>
          <MediaControls onRaise={props.onRaiseMedia} onFocusLeaving={focusDndSwitch} />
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
            <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={6}>
              {notifications.map((notification) => (
                <NotificationCard
                  key={notification.id}
                  notification={notification}
                  variant="listed"
                  now={props.now}
                  onBeforeRemove={keepFocusOnLastDismiss}
                />
              ))}
            </GtkBox>
          )}
        </GtkBox>
      </GtkScrolledWindow>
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
