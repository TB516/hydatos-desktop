import { useAtomSet } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as GObject from "@gtkx/gi/gobject";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import {
  GtkBox,
  GtkButton,
  GtkGestureClick,
  GtkImage,
  GtkLabel,
  GtkProgressBar,
} from "@gtkx/jsx/gtk";
import { useEffect, useMemo, useRef } from "react";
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
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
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

// A thin bar along a banner's bottom edge, counting down to when it hides. Its two halves meet
// flat in the middle and drain toward it, with no trough behind them, so only the bar shows.
const expiryHalf = css`
  & trough,
  & progress {
    min-width: 0;
    min-height: 3px;
    border-radius: 0;
  }

  & trough {
    background-color: transparent;
  }

  & progress {
    background-color: var(--accent-bg-color);
  }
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
  border-radius: ${theme.radiusImage};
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
  /** Runs right before a click removes this card, so a popover can keep keyboard focus inside. */
  onBeforeRemove?: () => void;
  /** A banner's time before it hides, from `bannerDuration`, or null while it stays. */
  durationMs?: number | null;
  /** Holds the banner's countdown, while the pointer is over it. */
  paused?: boolean;
}) {
  const { notification } = props;
  const dismiss = useAtomSet(dismissNotification);
  const invokeAction = useAtomSet(invokeNotificationAction);

  return (
    <GtkBox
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
              if (!notification.resident) {
                props.onBeforeRemove?.();
              }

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

/**
 * Shrinks from both ends toward the middle over `durationMs`, in step with the banner's timer: it
 * holds while `paused` and picks up where it stopped. Adwaita empties it straight away when the
 * system turns animations off.
 */
function ExpiryBar(props: { durationMs: number; paused: boolean }) {
  const boxRef = useRef<Gtk.Box | null>(null);
  const leftRef = useRef<Gtk.ProgressBar | null>(null);
  const rightRef = useRef<Gtk.ProgressBar | null>(null);
  const animationRef = useRef<Adw.TimedAnimation | null>(null);
  const isPausedRef = useRef(props.paused);

  useEffect(() => {
    const box = boxRef.current;
    const left = leftRef.current;
    const right = rightRef.current;

    if (box === null || left === null || right === null) {
      return;
    }

    // One animation drives both halves, so they stay mirrored through pauses.
    const animation = Adw.TimedAnimation.new(
      box,
      1,
      0,
      props.durationMs,
      Adw.CallbackAnimationTarget.new((fraction) => {
        left.setFraction(fraction);
        right.setFraction(fraction);
      }),
    );
    animation.setEasing(Adw.Easing.LINEAR);
    animationRef.current = animation;

    const start = () => {
      if (!isPausedRef.current) {
        animation.play();
      }
    };

    // Adwaita skips straight to the end of an animation on a widget that isn't mapped yet, so it
    // starts once the bar is on screen. Watched here rather than with `onMap`: a replaced banner's
    // new bar maps while React is still inserting it, before it can take a state update.
    let mapHandler: bigint | null = null;

    if (box.getMapped()) {
      start();
    } else {
      mapHandler = box.connect("map", () => {
        if (mapHandler !== null) {
          GObject.signalHandlerDisconnect(box, mapHandler);
          mapHandler = null;
        }

        start();
      });
    }

    return () => {
      if (mapHandler !== null) {
        GObject.signalHandlerDisconnect(box, mapHandler);
      }

      animation.pause();
      animationRef.current = null;
    };
  }, [props.durationMs]);

  useEffect(() => {
    isPausedRef.current = props.paused;
    const animation = animationRef.current;

    if (animation === null) {
      return;
    }

    const state = animation.getState();

    if (props.paused) {
      if (state === Adw.AnimationState.PLAYING) {
        animation.pause();
      }
    } else if (state === Adw.AnimationState.PAUSED) {
      animation.resume();
    } else if (state === Adw.AnimationState.IDLE && boxRef.current?.getMapped() === true) {
      animation.play();
    }
  }, [props.paused]);

  return (
    <GtkBox ref={boxRef} homogeneous spacing={0}>
      {/* Mirrors the right half, so screen readers only meet one bar. */}
      <GtkProgressBar
        ref={leftRef}
        fraction={1}
        inverted
        accessibleRole={Gtk.AccessibleRole.PRESENTATION}
        cssClasses={[expiryHalf]}
      />
      <GtkProgressBar
        ref={rightRef}
        fraction={1}
        accessibleLabel="Time left"
        cssClasses={[expiryHalf]}
      />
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
