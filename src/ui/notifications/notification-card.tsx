import { useAtomSet } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import { GtkBox, GtkButton, GtkGestureClick, GtkLabel } from "@gtkx/jsx/gtk";
import { useLayoutEffect, useRef } from "react";
import { dismissNotification, invokeNotificationAction } from "../../state/notifications.ts";
import type { ShellNotification } from "../../state/notifications.ts";
import { FittedLabel } from "../components/fitted-label.tsx";
import { surfaceFill, theme } from "../theme.ts";
import { ExpiryBar } from "./expiry-bar.tsx";
import { NotificationPicture } from "./notification-picture.tsx";

// The card's edge, which clips what's inside it to its rounded corners, like the expiry bar.
const card = css`
  border-radius: ${theme.radiusCard};
  border: 1px solid transparent;
  transition: background-image 150ms;
`;

// A banner floats on its own, so it gets the menus' card and a shadow.
const bannerCard = css`
  border-color: ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: ${theme.shadowFloating};
`;

// In the clock panel, a raised card like Quick Settings' drawers.
const listedCard = css`
  background-color: alpha(${theme.cardFg}, 0.08);
`;

// A tint over the card's own background, so a banner stays opaque under the pointer.
const clickableCard = css`
  &:hover {
    background-image: image(alpha(${theme.cardFg}, 0.06));
  }
`;

// A critical notification is edged in the system's warning color.
const criticalCard = css`
  border-color: alpha(var(--warning-color), 0.6);
`;

const cardContent = css`
  padding: 12px;
`;

const headerLabel = css`
  color: ${theme.dimFg};
  font-size: 0.9em;
`;

const dismissButton = css`
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  border-radius: 999px;
`;

const summaryLabel = css`
  font-weight: bold;
`;

const actionPill = css`
  min-height: 32px;
  border-radius: 999px;
  background-color: ${surfaceFill.idle};

  &:hover {
    background-color: ${surfaceFill.hover};
  }
`;

/**
 * One notification, GNOME-style: its app and age over its picture, summary and body, then up to
 * three action buttons. Clicking it invokes its `default` action when it has one, and the ×
 * dismisses it. Its age counts up to `now`. A banner that hides on its own counts down to it with
 * a thin accent bar along its bottom edge, which shrinks from both ends toward the middle.
 *
 * Its text wraps to the width it's given and never asks for more, like `FittedLabel`, so a long
 * body can't widen the banner or the clock panel.
 */
export function NotificationCard(props: {
  notification: ShellNotification;
  variant: "banner" | "listed";
  now: number;
  /** Runs when this card unmounts while one of its widgets has focus, so a popover keeps focus. */
  onFocusLeaving?: () => void;
  /** A banner's time before it hides, from `bannerDuration`, or null while it stays. */
  durationMs?: number | null;
  /** Holds the banner's countdown, while the pointer is over it. */
  paused?: boolean;
}) {
  const { notification, onFocusLeaving } = props;
  const dismiss = useAtomSet(dismissNotification);
  const invokeAction = useAtomSet(invokeNotificationAction);
  const cardRef = useRef<Gtk.Box | null>(null);

  // Move focus back into the popover if this card unmounts while focused (whether dismissed by
  // click or closed externally by the app), so Escape keeps closing the popover.
  useLayoutEffect(() => {
    const card = cardRef.current;

    return () => {
      if (card !== null && card.getFocusChild() !== null) {
        onFocusLeaving?.();
      }
    };
  }, [onFocusLeaving]);

  return (
    <GtkBox
      ref={cardRef}
      orientation={Gtk.Orientation.VERTICAL}
      hexpand
      overflow={Gtk.Overflow.HIDDEN}
      cssClasses={cx(
        "hydatos-notification",
        notification.urgency === "critical" && "critical",
        card,
        props.variant === "banner" ? bannerCard : listedCard,
        notification.hasDefaultAction && clickableCard,
        notification.urgency === "critical" && criticalCard,
      )}
      controllers={
        notification.hasDefaultAction ? (
          <GtkGestureClick
            onReleased={() => {
              // The × and action buttons claim their own clicks, so this only sees the rest.
              invokeAction({ id: notification.id, key: "default" });
            }}
          />
        ) : undefined
      }
    >
      <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={8} cssClasses={[cardContent]}>
        <GtkBox spacing={6}>
          <FittedLabel
            label={`${notification.appName} · ${formatAge(props.now - notification.receivedAt)}`}
            hexpand
            cssClasses={[headerLabel]}
          />
          <GtkButton
            iconName="window-close-symbolic"
            accessibleLabel="Dismiss"
            valign={Gtk.Align.START}
            cssClasses={cx("flat", dismissButton)}
            onClicked={() => {
              dismiss(notification.id);
            }}
          />
        </GtkBox>
        <GtkBox spacing={12}>
          <NotificationPicture image={notification.image} />
          <GtkBox
            orientation={Gtk.Orientation.VERTICAL}
            spacing={2}
            hexpand
            valign={Gtk.Align.CENTER}
          >
            <GtkLabel
              label={notification.summary}
              xalign={0}
              maxWidthChars={1}
              wrap
              wrapMode={Pango.WrapMode.WORD_CHAR}
              lines={2}
              ellipsize={Pango.EllipsizeMode.END}
              cssClasses={[summaryLabel]}
            />
            {notification.body !== "" && (
              <GtkLabel
                label={notification.body}
                useMarkup
                xalign={0}
                maxWidthChars={1}
                wrap
                wrapMode={Pango.WrapMode.WORD_CHAR}
                lines={props.variant === "banner" ? 3 : 6}
                ellipsize={Pango.EllipsizeMode.END}
              />
            )}
          </GtkBox>
        </GtkBox>
        {notification.actions.length > 0 && (
          <GtkBox spacing={6} homogeneous>
            {notification.actions.map((action) => (
              <GtkButton
                key={action.key}
                accessibleLabel={action.label}
                cssClasses={cx("flat", actionPill)}
                onClicked={() => {
                  invokeAction({ id: notification.id, key: action.key });
                }}
              >
                <GtkLabel
                  label={action.label}
                  maxWidthChars={1}
                  ellipsize={Pango.EllipsizeMode.END}
                />
              </GtkButton>
            ))}
          </GtkBox>
        )}
      </GtkBox>
      {props.variant === "banner" && typeof props.durationMs === "number" && (
        // A replaced notification counts down again from the start.
        <ExpiryBar
          key={`${notification.id}-${notification.receivedAt}`}
          durationMs={props.durationMs}
          paused={props.paused ?? false}
        />
      )}
    </GtkBox>
  );
}

/** How long ago something happened, GNOME-style: "now", "5m", "2h" or "3d". */
export function formatAge(elapsedMs: number): string {
  const minutes = Math.floor(elapsedMs / 60_000);

  if (minutes < 1) {
    return "now";
  }

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return `${hours}h`;
  }

  return `${Math.floor(hours / 24)}d`;
}
