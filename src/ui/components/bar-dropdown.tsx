import { css, cx } from "@gtkx/css";
import { GtkPopover } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { theme } from "../theme.ts";

// A GNOME menu card that slides down out of the bar as it opens. GTK skips the animation
// when the system turns animations off.
const card = css`
  & > contents {
    margin-top: 6px;
    padding: 6px;
    border-radius: 20px;
    border: 1px solid ${theme.cardBorder};
    background-color: ${theme.cardBg};
    color: ${theme.cardFg};
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
    animation: hydatos-drop-down 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  @keyframes hydatos-drop-down {
    from {
      opacity: 0;
      transform: translateY(-16px);
    }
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
  return (
    <GtkPopover
      hasArrow={false}
      visible={props.open}
      onClosed={props.onClosed}
      cssClasses={cx("hydatos-dropdown", props.name, card, props.size === "panel" && panel)}
    >
      {props.children}
    </GtkPopover>
  );
}
