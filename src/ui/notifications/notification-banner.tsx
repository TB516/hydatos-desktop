import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { GtkBox, GtkEventControllerMotion, GtkRevealer, GtkWindow } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useState } from "react";
import {
  notificationState,
  setNotificationBannerHovered,
  type ShellNotification,
} from "../../state/notifications.ts";
import { NotificationCard } from "./notification-card.tsx";

const BANNER_WIDTH = 400;

const bannerWindow = css`
  background-color: transparent;
`;

// Room for the card's shadow inside the transparent window.
const bannerMargin = css`
  margin: 0 12px 18px;
`;

/**
 * The GNOME-style notification banner, top center on the focused monitor, one at a time. It
 * fades in and out, keeps showing the last notification while it fades out, and holds its
 * timer while the pointer is over it.
 */
export function NotificationBanner() {
  const result = useAtomValue(notificationState);
  const banner = AsyncResult.isSuccess(result) ? result.value.banner : null;
  const [shown, setShown] = useState(banner);
  const hide = useCallback(() => setShown(null), []);

  if (banner !== null && banner !== shown) {
    setShown(banner);
  }

  if (shown === null) {
    return null;
  }

  return <BannerWindow notification={shown} visible={banner !== null} onHidden={hide} />;
}

function BannerWindow(props: {
  notification: ShellNotification;
  visible: boolean;
  onHidden: () => void;
}) {
  const setHovered = useAtomSet(setNotificationBannerHovered);
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const reveal = props.visible && isMapped;
  const { onHidden } = props;

  // If the banner goes before the window maps, the revealer never runs a fade-out to call onHidden.
  useEffect(() => {
    if (!props.visible && !isMapped) {
      onHidden();
    }
  }, [props.visible, isMapped, onHidden]);

  const makeBannerSurface = useCallback((window: Gtk.Window | null) => {
    if (window === null) {
      return;
    }

    // No output, so the compositor puts it on the focused monitor.
    if (!LayerShell.isLayerWindow(window)) {
      LayerShell.initForWindow(window);
      LayerShell.setNamespace(window, "hydatos-notification");
      LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
      LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.NONE);
      LayerShell.setAnchor(window, LayerShell.Edge.TOP, true);
      LayerShell.setMargin(window, LayerShell.Edge.TOP, 6);
    }

    setIsLayerSurface(true);
  }, []);

  return (
    <GtkWindow
      ref={makeBannerSurface}
      visible={isLayerSurface}
      decorated={false}
      canFocus={false}
      // Ignores pointer enter and clicks while fading out, so hover pause can't get stuck.
      canTarget={props.visible}
      cssClasses={["hydatos-notification-banner", bannerWindow]}
    >
      <GtkRevealer
        transitionType={Gtk.RevealerTransitionType.CROSSFADE}
        transitionDuration={150}
        revealChild={reveal}
        onMap={() => setIsMapped(true)}
        // Only a finished fade-out hides the banner. A new one mid-fade turns it back around.
        onNotifyChildRevealed={(revealed, revealer) => {
          if (!revealed && !revealer.getRevealChild()) {
            props.onHidden();
          }
        }}
        controllers={
          <GtkEventControllerMotion
            onEnter={() => setHovered(true)}
            onLeave={() => setHovered(false)}
          />
        }
      >
        <GtkBox widthRequest={BANNER_WIDTH} cssClasses={[bannerMargin]}>
          {/* A banner is always new. */}
          <NotificationCard
            notification={props.notification}
            variant="banner"
            now={props.notification.receivedAt}
          />
        </GtkBox>
      </GtkRevealer>
    </GtkWindow>
  );
}
