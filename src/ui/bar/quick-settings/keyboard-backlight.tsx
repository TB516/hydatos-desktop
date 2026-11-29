import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import { GtkBox, GtkLabel } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";
import {
  keyboardBacklightState,
  setKeyboardBacklightLevel,
  toggleKeyboardBacklight,
} from "../../../state/keyboard-backlight.ts";
import type { QuickToggleTile } from "./quick-toggle.tsx";
import { LevelSlider } from "./sliders.tsx";

// Room for "100%", so the slider keeps its width as the level changes.
const readout = css`
  min-width: 3.2em;
`;

/**
 * The keyboard backlight quick toggle, which turns it off or back on at its last level, with a
 * brightness slider in its drawer. Hidden without a keyboard backlight.
 */
export function useKeyboardBacklightToggle(): QuickToggleTile | null {
  const result = useAtomValue(keyboardBacklightState);
  const toggle = useAtomSet(toggleKeyboardBacklight);

  if (!AsyncResult.isSuccess(result) || !result.value.available) {
    return null;
  }

  const { level, steps } = result.value;
  const tile = {
    id: "keyboard-backlight",
    label: "Keyboard",
    subtitle: level > 0 && steps > 1 ? `${Math.round(level * 100)}%` : null,
    iconName: "keyboard-brightness-symbolic",
    active: level > 0,
    onToggle: () => toggle(),
  };

  if (steps <= 1) {
    return tile;
  }

  return {
    ...tile,
    drawerTitle: "Keyboard Backlight",
    drawer: <KeyboardBrightnessSlider level={level} steps={steps} />,
  };
}

/**
 * Snaps to the keyboard's own steps, so every stop is a brightness it really has, with the level
 * beside it.
 */
function KeyboardBrightnessSlider(props: { level: number; steps: number }) {
  const [levelChange, setLevel] = useAtom(setKeyboardBacklightLevel);
  // The level last picked here. UPower reports the new level a moment after the call returns, so
  // the slider holds it until then, rather than flicking back to the old level in between.
  const [picked, setPicked] = useState<number | null>(null);

  if (
    picked !== null &&
    Math.round(props.level * props.steps) === Math.round(picked * props.steps)
  ) {
    setPicked(null);
  }

  // Follows the reported level again if UPower never reports the picked one, like when the change
  // failed.
  useEffect(() => {
    if (picked === null || levelChange.waiting) {
      return;
    }

    const timeout = setTimeout(() => setPicked(null), 1_000);
    return () => clearTimeout(timeout);
  }, [picked, levelChange.waiting]);

  const shownLevel = picked ?? props.level;

  return (
    <GtkBox spacing={6}>
      <LevelSlider
        label="Keyboard Brightness"
        value={props.level}
        steps={props.steps}
        changing={levelChange.waiting || picked !== null}
        onChange={(level) => {
          setPicked(level);
          setLevel(level);
        }}
      />
      <GtkLabel
        label={`${Math.round(shownLevel * 100)}%`}
        xalign={1}
        cssClasses={["numeric", readout]}
      />
    </GtkBox>
  );
}
