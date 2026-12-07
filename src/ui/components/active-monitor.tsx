import type * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkEventControllerKey, GtkGestureClick } from "@gtkx/jsx/gtk";
import { useState } from "react";

/**
 * Which of `monitors` shows a full-screen surface's interactive content, like the lock screen's
 * prompt, while the rest show only the backdrop: the last one activated, or the first one until
 * then, or again once the activated one is unplugged.
 */
export function useActiveMonitor(monitors: ReadonlyArray<Gdk.Monitor>) {
  const [chosen, setChosen] = useState<Gdk.Monitor | null>(null);
  const active = chosen !== null && monitors.includes(chosen) ? chosen : (monitors[0] ?? null);

  return { active, activate: setChosen };
}

/**
 * Controllers for one monitor's window that make it the active one when it's clicked, or it gets a
 * key while not active, as when the compositor focuses it. Pair with the window's
 * `onNotifyIsActive`. They only notice the events, leaving them to the window's content. The
 * pointer merely passing over a monitor doesn't count: the keyboard stays with the window the
 * compositor focused, so moving the prompt there would drop what's typed next.
 */
export function monitorActivationControllers(props: { active: boolean; onActivate: () => void }) {
  return [
    <GtkGestureClick
      key="activate-on-click"
      propagationPhase={Gtk.PropagationPhase.CAPTURE}
      onPressed={props.onActivate}
    />,
    <GtkEventControllerKey
      key="activate-on-key"
      propagationPhase={Gtk.PropagationPhase.CAPTURE}
      onKeyPressed={() => {
        if (!props.active) {
          props.onActivate();
        }

        return false;
      }}
    />,
  ];
}
