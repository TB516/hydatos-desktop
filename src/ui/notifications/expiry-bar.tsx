import { css } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import * as GObject from "@gtkx/gi/gobject";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkProgressBar } from "@gtkx/jsx/gtk";
import { useEffect, useRef } from "react";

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

export /**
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

    // One animation drives both halves, so they stay mirrored through pauses. It's a property
    // target and a binding, since a callback here would reach the animation and keep it alive.
    const animation = new Adw.TimedAnimation({
      widget: box,
      valueFrom: 1,
      valueTo: 0,
      duration: props.durationMs,
      easing: Adw.Easing.LINEAR,
      target: Adw.PropertyAnimationTarget.new(left, "fraction"),
    });
    const binding = left.bindProperty("fraction", right, "fraction", GObject.BindingFlags.DEFAULT);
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
      binding.unbind();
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
