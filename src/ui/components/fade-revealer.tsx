import * as Gtk from "@gtkx/gi/gtk";
import { GtkRevealer } from "@gtkx/jsx/gtk";
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { FADE_MS } from "../motion.ts";

/**
 * Keeps showing the last non-null `value` while it fades out after going back to null. Render
 * nothing while `shown` is null, and pass `visible` and `onHidden` to the `FadeRevealer` (or a
 * window built on one, like `DialogWindow`).
 */
export function useLastShown<T>(value: T | null) {
  const [shown, setShown] = useState(value);
  const onHidden = useCallback(() => setShown(null), []);

  if (value !== null && value !== shown) {
    setShown(value);
  }

  return { shown, visible: value !== null, onHidden };
}

/**
 * Crossfades `children` in once it maps, and out while `visible` is false, running `onHidden` once
 * they're gone, which is when to unmount it. Setting `visible` again mid-fade turns it back around.
 * `transitionDuration` is the fade's length in milliseconds, `FADE_MS` by default.
 */
export function FadeRevealer(props: {
  visible: boolean;
  onHidden: () => void;
  transitionDuration?: number | undefined;
  children: ReactNode;
}) {
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const { visible, onHidden } = props;

  // If it's hidden before it maps, the revealer never runs a fade-out to call onHidden.
  useEffect(() => {
    if (!visible && !isMapped) {
      onHidden();
    }
  }, [visible, isMapped, onHidden]);

  return (
    <GtkRevealer
      transitionType={Gtk.RevealerTransitionType.CROSSFADE}
      transitionDuration={props.transitionDuration ?? FADE_MS}
      revealChild={visible && isMapped}
      onMap={() => setIsMapped(true)}
      // Only a finished fade-out hides it. Showing it again mid-fade turns it back around.
      onNotifyChildRevealed={(revealed, revealer) => {
        if (!revealed && !revealer.getRevealChild()) {
          onHidden();
        }
      }}
    >
      {props.children}
    </GtkRevealer>
  );
}
