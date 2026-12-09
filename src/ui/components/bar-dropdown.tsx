import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkPopover } from "@gtkx/jsx/gtk";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { BarEdge } from "../../state/settings.ts";
import { GLIDE_CURVE, GLIDE_MS, ROW_HOVER_TRANSITION } from "../motion.ts";
import { theme } from "../theme.ts";

// A GNOME menu card. Starts invisible while closed so the first frame after map never flashes.
const card = css`
  @keyframes hydatos-dropdown-in {
    from {
      opacity: 0;
      transform: translateY(-6px);
    }

    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  & > contents {
    margin-top: 6px;
    padding: 6px;
    border-radius: ${theme.radiusMenu};
    border: 1px solid ${theme.cardBorder};
    background-color: ${theme.cardBg};
    color: ${theme.cardFg};
    box-shadow: ${theme.shadowMenu};
    opacity: 0;
  }
`;

/** A clickable row in a bar menu, like a tray menu item or a command. */
export const menuRow = css`
  min-height: 0;
  padding: 9px 12px;
  border-radius: ${theme.radiusRow};
  font-weight: normal;
  transition: ${ROW_HOVER_TRANSITION};

  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

// A smooth glide out from the bar edge (fast start so clicks feel instant, soft settle at the
// end), without scale blur on text. Removing the class on unmap resets it for the next open.
const mappedCard = css`
  & > contents {
    opacity: 1;
    animation: hydatos-dropdown-in ${GLIDE_MS}ms ${GLIDE_CURVE} both;
  }
`;

// From a bar at the bottom, the card sits above the bar and glides up out of it.
const bottomCard = css`
  @keyframes hydatos-dropdown-up {
    from {
      opacity: 0;
      transform: translateY(6px);
    }

    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  & > contents {
    margin-top: 0;
    margin-bottom: 6px;
  }
`;

const mappedBottomCard = css`
  & > contents {
    animation-name: hydatos-dropdown-up;
  }
`;

// GNOME rounds its bigger panels, like the date menu, more than its menus.
const panel = css`
  & > contents {
    padding: 12px;
    border-radius: ${theme.radiusPanel};
  }
`;

/**
 * Counts the bar's open dropdowns, so the bar only takes the keyboard while one is open. A
 * dropdown calls it when it opens, and the function it returns when it closes or goes away.
 */
export const BarDropdownTracker = createContext<(() => () => void) | null>(null);

/** The edge of the screen the bar sits on, so its dropdowns open away from it. */
export const BarDropdownEdge = createContext<BarEdge>("top");

/**
 * A menu or panel that drops down from the bar, styled like GNOME Shell's. A panel is a
 * larger dropdown with room for several sections, like the clock panel. `name` is a stable
 * class for user stylesheets, such as `hydatos-command-menu`.
 *
 * From a bar at the bottom of the screen, it opens upward instead.
 *
 * Inside a menu button, the button opens and closes it. Anywhere else, `open` does, and
 * `onClosed` runs when it closes itself, on Escape or a click outside it. `controllers` are added to
 * the popover itself, so they also see presses on the card's padding around `children`. `halign`
 * lines the card up with its button's start or end edge instead of centering it under the button.
 * `children` mount when it first opens, and stay mounted after it closes.
 */
export function BarDropdown(props: {
  size: "menu" | "panel";
  name: string;
  accessibleLabel?: string;
  open?: boolean;
  onClosed?: () => void;
  controllers?: ReactNode;
  halign?: Gtk.Align;
  children: ReactNode;
}) {
  const [isMapped, setIsMapped] = useState(false);
  // Its contents mount on the first open and then stay, which keeps them off the bar's startup
  // while later opens stay instant.
  const [hasOpened, setHasOpened] = useState(props.open === true);
  const trackOpen = useContext(BarDropdownTracker);
  const edge = useContext(BarDropdownEdge);
  const popoverRef = useRef<Gtk.Popover | null>(null);

  if (props.open === true && !hasOpened) {
    setHasOpened(true);
  }

  const isPanel = props.size === "panel";

  // GTK focuses the first control when a popover shows, which the first open does before its
  // contents mount, so this focuses once they have.
  useLayoutEffect(() => {
    const popover = popoverRef.current;

    if (hasOpened && popover !== null && popover.getVisible()) {
      focusOnOpen(popover, isPanel);
    }
  }, [hasOpened, isPanel]);

  // Paired, so the bar's count stays right however the dropdown goes away.
  useLayoutEffect(() => {
    if (!isMapped || trackOpen === null) {
      return;
    }

    return trackOpen();
  }, [isMapped, trackOpen]);

  return (
    <GtkPopover
      ref={popoverRef}
      hasArrow={false}
      position={edge === "bottom" ? Gtk.PositionType.TOP : Gtk.PositionType.BOTTOM}
      halign={props.halign}
      visible={props.open}
      onClosed={props.onClosed}
      controllers={props.controllers}
      accessibleLabel={props.accessibleLabel}
      focusable={isPanel}
      onShow={(popover) => {
        setHasOpened(true);
        focusOnOpen(popover, isPanel);
      }}
      onMap={() => setIsMapped(true)}
      onUnmap={() => setIsMapped(false)}
      cssClasses={cx(
        "hydatos-dropdown",
        props.name,
        card,
        props.size === "panel" && panel,
        isMapped && mappedCard,
        edge === "bottom" && bottomCard,
        edge === "bottom" && isMapped && mappedBottomCard,
      )}
    >
      {hasOpened ? props.children : null}
    </GtkPopover>
  );
}

/**
 * Focuses a dropdown that has just opened. A menu focuses its first row, as GTK does. A panel holds
 * the keyboard focus itself instead, so Escape still closes it and Tab steps into it, but no
 * control shows a focus ring or takes Space or Enter, like the × on the newest notification.
 */
function focusOnOpen(popover: Gtk.Popover, isPanel: boolean) {
  if (isPanel) {
    popover.grabFocus();
  } else if (popover.getFocusChild() === null) {
    popover.childFocus(Gtk.DirectionType.TAB_FORWARD);
  }
}
