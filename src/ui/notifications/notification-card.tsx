import { useAtomSet } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import { GtkBox, GtkButton, GtkGestureClick, GtkImage, GtkLabel } from "@gtkx/jsx/gtk";
import { useMemo } from "react";
import {
  dismissNotification,
  invokeNotificationAction,
  type NotificationImage,
  type NotificationPixels,
  type ShellNotification,
} from "../../state/notifications.ts";
import { isThemedIcon } from "../bar/tray/tray-icon.tsx";
import { FittedLabel } from "../components/fitted-label.tsx";
import { theme } from "../theme.ts";

const IMAGE_SIZE = 32;
/** Shown for a notification without a picture, or one that can't be drawn. */
const FALLBACK_ICON = "preferences-system-notifications-symbolic";

const card = css`
  padding: 12px;
  border-radius: 18px;
  border: 1px solid transparent;
  transition: background-color 150ms;
`;

// A banner floats on its own, so it gets the menus' card and a shadow.
const bannerCard = css`
  border-color: ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
`;

// In the clock panel, a raised card like Quick Settings' drawers.
const listedCard = css`
  background-color: alpha(${theme.cardFg}, 0.08);
`;

const clickableCard = css`
  &:hover {
    background-color: alpha(${theme.cardFg}, 0.14);
  }
`;

// A critical notification is edged in the system's warning color.
const criticalCard = css`
  border-color: alpha(var(--warning-color), 0.6);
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

const image = css`
  border-radius: 8px;
`;

const summaryLabel = css`
  font-weight: bold;
`;

const actionPill = css`
  min-height: 32px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);

  &:hover {
    background-color: alpha(${theme.cardFg}, 0.2);
  }
`;

// Avoids rebuilding the texture when the same notification re-renders.
const pixelTextures = new WeakMap<Uint8Array, Gdk.Texture>();

/**
 * One notification, GNOME-style: its app and age over its picture, summary and body, then up to
 * three action buttons. Clicking it invokes its `default` action when it has one, and the ×
 * dismisses it. Its age counts up to `now`.
 *
 * Its text wraps to the width it's given and never asks for more, like `FittedLabel`, so a long
 * body can't widen the banner or the clock panel.
 */
export function NotificationCard(props: {
  notification: ShellNotification;
  variant: "banner" | "listed";
  now: number;
  /** Runs right before a click removes this card, so a popover can keep keyboard focus inside. */
  onBeforeRemove?: () => void;
}) {
  const { notification } = props;
  const dismiss = useAtomSet(dismissNotification);
  const invokeAction = useAtomSet(invokeNotificationAction);

  return (
    <GtkBox
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      hexpand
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
              if (!notification.resident) {
                props.onBeforeRemove?.();
              }

              invokeAction({ id: notification.id, key: "default" });
            }}
          />
        ) : undefined
      }
    >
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
            props.onBeforeRemove?.();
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
                if (!notification.resident) {
                  props.onBeforeRemove?.();
                }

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
  );
}

function NotificationPicture(props: { image: NotificationImage | null }) {
  const { image: picture } = props;
  const fileIcon = useMemo(
    () => (picture?.kind === "file" ? Gio.FileIcon.new(Gio.File.newForPath(picture.path)) : null),
    [picture],
  );

  if (picture?.kind === "pixels") {
    return (
      <GtkImage
        paintable={pixelsTexture(picture)}
        pixelSize={IMAGE_SIZE}
        valign={Gtk.Align.START}
        cssClasses={[image]}
      />
    );
  }

  if (fileIcon !== null) {
    return (
      <GtkImage
        gicon={fileIcon}
        pixelSize={IMAGE_SIZE}
        valign={Gtk.Align.START}
        cssClasses={[image]}
      />
    );
  }

  const iconName =
    picture?.kind === "icon" && isThemedIcon(picture.iconName) ? picture.iconName : FALLBACK_ICON;

  return <GtkImage iconName={iconName} pixelSize={IMAGE_SIZE} valign={Gtk.Align.START} />;
}

function pixelsTexture(pixels: NotificationPixels): Gdk.Texture {
  const cached = pixelTextures.get(pixels.bytes);

  if (cached !== undefined) {
    return cached;
  }

  // The spec's `image-data` is GdkPixbuf's layout: straight, not premultiplied, alpha.
  const texture = Gdk.MemoryTexture.new(
    pixels.width,
    pixels.height,
    pixels.hasAlpha ? Gdk.MemoryFormat.R8G8B8A8 : Gdk.MemoryFormat.R8G8B8,
    new GLib.Bytes(pixels.bytes),
    pixels.rowstride,
  );
  pixelTextures.set(pixels.bytes, texture);

  return texture;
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
