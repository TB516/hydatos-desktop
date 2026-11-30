import { css, cx } from "@gtkx/css";
import { GtkPopover } from "@gtkx/jsx/gtk";
import { type ReactNode, useState } from "react";
import { theme } from "../theme.ts";

// A GNOME menu card. Starts invisible while closed so the first frame after map never flashes
// before the fade begins.
const card = css`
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

// Fades the card in once mapped, matching GNOME's 150ms popup timing. Removing this class on unmap
// resets it immediately without a transition, ready for the next open. GTK skips transitions when
// the system turns animations off.
const mappedCard = css`
  & > contents {
    opacity: 1;
    transition: opacity 150ms ease-out;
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
 * A menu or panel that drops down from the bar, styled like GNOME Shell's. A panel is a
 * larger dropdown with room for several sections, like the clock panel. `name` is a stable
 * class for user stylesheets, such as `hydatos-command-menu`.
 *
 * Inside a menu button, the button opens and closes it. Anywhere else, `open` does, and
 * `onClosed` runs when it closes itself, on Escape or a click outside it.
 */
export function BarDropdown(props: {
  size: "menu" | "panel";
  name: string;
  open?: boolean;
  onClosed?: () => void;
  children: ReactNode;
}) {
  const [isMapped, setIsMapped] = useState(false);

  return (
    <GtkPopover
      hasArrow={false}
      visible={props.open}
      onClosed={props.onClosed}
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
