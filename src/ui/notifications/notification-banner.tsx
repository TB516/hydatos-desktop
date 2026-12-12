import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { GtkBox, GtkEventControllerMotion, GtkWindow } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  bannerDuration,
  notificationState,
  setNotificationBannerHovered,
} from "../../state/notifications.ts";
import type { ShellNotification } from "../../state/notifications.ts";
import { GLIDE_CURVE, GLIDE_MS } from "../motion.ts";
import { NotificationCard } from "./notification-card.tsx";

const BANNER_WIDTH = 400;
const FADE_OUT_MS = 150;

const bannerWindow = css`
  background-color: transparent;
`;

// Room inside the transparent window for the card's shadow, and above it for the card to drop in
// from. Starts invisible, so the first frame after the window maps never flashes.
const bannerFrame = css`
  @keyframes hydatos-banner-in {
    from {
      opacity: 0;
      transform: translateY(-8px);
    }

    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  margin: 8px 12px 18px;
  opacity: 0;
`;

// The bar's menus' glide: a fast start, so it feels immediate, and a soft settle.
const enteredFrame = css`
  opacity: 1;
  animation: hydatos-banner-in ${GLIDE_MS}ms ${GLIDE_CURVE} both;
`;

/**
 * The GNOME-style notification banner, top center on `monitor`, or on the focused monitor
 * without one, one at a time. It drops in and fades out, keeps showing the last notification
 * while it fades out, and holds its timer while the pointer is over it. The next notification
 * waits for the last one to fade out, then drops in on its own; an app replacing the shown one
 * updates it in place.
 */
export function NotificationBanner(props: { monitor: Gdk.Monitor | null }) {
  const result = useAtomValue(notificationState);
  const banner = AsyncResult.isSuccess(result) ? result.value.banner : null;
  const [shown, setShown] = useState(banner);
  const hide = useCallback(() => setShown(null), []);

  if (banner !== null && banner !== shown && (shown === null || banner.id === shown.id)) {
    setShown(banner);
  }

  if (shown === null) {
    return null;
  }

  return (
    // A new window for each notification, so each one drops in from the top.
    <BannerWindow
      key={shown.id}
      notification={shown}
      visible={banner?.id === shown.id}
      monitor={props.monitor}
      onHidden={hide}
    />
  );
}

function BannerWindow(props: {
  notification: ShellNotification;
  visible: boolean;
  monitor: Gdk.Monitor | null;
  onHidden: () => void;
}) {
  const setHovered = useAtomSet(setNotificationBannerHovered);
  const [isHovered, setIsHovered] = useState(false);
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // The drop-in waits for the window to map, so it never runs before anything is on screen.
  const [isMapped, setIsMapped] = useState(false);
  const frameRef = useRef<Gtk.Box | null>(null);
  const fadeRef = useRef<Adw.TimedAnimation | null>(null);
  const { visible, monitor, onHidden } = props;

  // The banner's timer forgets the pointer once the banner goes, so its expiry bar does too.
  if (!visible && isHovered) {
    setIsHovered(false);
  }

  // A going banner's window may go before the pointer leaves it, so this tells the timer, which
  // may already be the next banner's waiting to drop in.
  useEffect(() => {
    if (!visible) {
      setHovered(false);
    }
  }, [visible, setHovered]);

  // Fades out once the banner goes, and back in if a new one comes mid-fade. Only a finished
  // fade-out hides it. Adwaita finishes straight away when the system turns animations off.
  useEffect(() => {
    const frame = frameRef.current;

    if (!isMapped || frame === null) {
      // Gone before the window mapped, so there's nothing to fade.
      if (!visible) {
        onHidden();
      }

      return;
    }

    let fade = fadeRef.current;

    if (fade === null) {
      if (visible) {
        return;
      }

      const animation = new Adw.TimedAnimation({
        widget: frame,
        valueFrom: 1,
        valueTo: 0,
        duration: FADE_OUT_MS,
        target: Adw.PropertyAnimationTarget.new(frame, "opacity"),
      });
      animation.connect("done", () => {
        if (animation.getValueTo() === 0) {
          onHidden();
        }
      });
      fadeRef.current = animation;
      fade = animation;
    }

    fade.setValueFrom(frame.getOpacity());
    fade.setValueTo(visible ? 1 : 0);
    fade.play();
  }, [visible, isMapped, onHidden]);

  useEffect(() => () => fadeRef.current?.pause(), []);

  const makeBannerSurface = useCallback(
    (window: Gtk.Window | null) => {
      if (window === null) {
        return;
      }

      if (!LayerShell.isLayerWindow(window)) {
        LayerShell.initForWindow(window);
        LayerShell.setNamespace(window, "hydatos-notification");
        LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
        LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.NONE);
        LayerShell.setAnchor(window, LayerShell.Edge.TOP, true);
      }

      // Without a monitor, the compositor puts it on the focused one.
      LayerShell.setMonitor(window, monitor);
      setIsLayerSurface(true);
    },
    [monitor],
  );

  return (
    <GtkWindow
      ref={makeBannerSurface}
      visible={isLayerSurface}
      decorated={false}
      canFocus={false}
      // Ignores pointer enter and clicks while fading out, so hover pause can't get stuck.
      canTarget={visible}
      cssClasses={["hydatos-notification-banner", bannerWindow]}
    >
      <GtkBox
        ref={frameRef}
        widthRequest={BANNER_WIDTH}
        onMap={() => setIsMapped(true)}
        cssClasses={cx(bannerFrame, isMapped && enteredFrame)}
        controllers={
          <GtkEventControllerMotion
            onEnter={() => {
              setIsHovered(true);
              setHovered(true);
            }}
            onLeave={() => {
              setIsHovered(false);
              setHovered(false);
            }}
          />
        }
      >
        {/* A banner is always new. */}
        <NotificationCard
          notification={props.notification}
          variant="banner"
          now={props.notification.receivedAt}
          durationMs={bannerDuration(props.notification)}
          paused={isHovered}
        />
      </GtkBox>
    </GtkWindow>
  );
}
