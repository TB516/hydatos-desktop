import { css, cx } from "@gtkx/css";
import { GtkPopover } from "@gtkx/jsx/gtk";
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";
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
    border-radius: 20px;
    border: 1px solid ${theme.cardBorder};
    background-color: ${theme.cardBg};
    color: ${theme.cardFg};
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
    opacity: 0;
  }
`;

// Smooth 160ms glide out from the bar edge (fast start so clicks feel instant, soft settle at the
// end), without scale blur on text. Removing the class on unmap resets it for the next open.
const mappedCard = css`
  & > contents {
    opacity: 1;
    animation: hydatos-dropdown-in 160ms cubic-bezier(0.16, 1, 0.3, 1) both;
  }
`;

// GNOME rounds its bigger panels, like the date menu, more than its menus.
const panel = css`
  & > contents {
    padding: 12px;
    border-radius: 30px;
  }
`;

/**
 * Counts the bar's open dropdowns, so the bar only takes the keyboard while one is open. A
 * dropdown calls it when it opens, and the function it returns when it closes or goes away.
 */
export const BarDropdownTracker = createContext<(() => () => void) | null>(null);

/**
 * A menu or panel that drops down from the bar, styled like GNOME Shell's. A panel is a
 * larger dropdown with room for several sections, like the clock panel. `name` is a stable
 * class for user stylesheets, such as `hydatos-command-menu`.
 *
 * Inside a menu button, the button opens and closes it. Anywhere else, `open` does, and
 * `onClosed` runs when it closes itself, on Escape or a click outside it. `controllers` are added to
 * the popover itself, so they also see presses on the card's padding around `children`.
 */
export function BarDropdown(props: {
  size: "menu" | "panel";
  name: string;
  open?: boolean;
  onClosed?: () => void;
  controllers?: ReactNode;
  children: ReactNode;
}) {
  const [isMapped, setIsMapped] = useState(false);
  const trackOpen = useContext(BarDropdownTracker);

  // Paired, so the bar's count stays right however the dropdown goes away.
  useLayoutEffect(() => {
    if (!isMapped || trackOpen === null) {
      return;
    }

    return trackOpen();
  }, [isMapped, trackOpen]);

  return (
    <GtkPopover
      hasArrow={false}
      visible={props.open}
      onClosed={props.onClosed}
      controllers={props.controllers}
      onMap={() => setIsMapped(true)}
      onUnmap={() => setIsMapped(false)}
      cssClasses={cx(
        "hydatos-dropdown",
        props.name,
        card,
        props.size === "panel" && panel,
        isMapped && mappedCard,
      )}
    >
      {props.children}
    </GtkPopover>
  );
}
