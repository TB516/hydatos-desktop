import { css, cx } from "@gtkx/css";
import { useState } from "react";

// Hidden until its window maps, so the first frame never flashes it at full strength.
const hidden = css`
  @keyframes hydatos-desktop-in {
    from {
      opacity: 0;
    }

    to {
      opacity: 1;
    }
  }

  opacity: 0;
`;

// A soft ease-out, gentle enough that the desktop settles in rather than pops. GTK skips CSS
// animations when the system turns animations off, which leaves it shown straight away.
const shown = css`
  opacity: 1;
  animation: hydatos-desktop-in 220ms ease-out both;
`;

/**
 * Fades a desktop window, like the bar or a wallpaper, in once it maps instead of snapping onto
 * the screen in one frame. Spread the result onto the window, adding its own classes to
 * `classes`.
 */
export function useDesktopFadeIn(...classes: ReadonlyArray<string>) {
  const [isMapped, setIsMapped] = useState(false);

  return {
    cssClasses: cx(...classes, hidden, isMapped && shown),
    onMap: () => setIsMapped(true),
  };
}
