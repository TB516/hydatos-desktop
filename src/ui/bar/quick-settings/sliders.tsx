import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import { GtkAdjustment, GtkBox, GtkButton, GtkImage, GtkScale } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import {
  audioState,
  setDefaultOutput,
  setSpeakerVolume,
  speakerOsd,
  toggleSpeakerMute,
} from "../../../state/audio.ts";
import { brightnessLevel, setBrightnessLevel } from "../../../state/brightness.ts";
import { Drawer, DrawerRow, dimmed } from "./drawer.tsx";

const iconButton = css`
  min-width: 34px;
  min-height: 34px;
  padding: 0;
  border-radius: 999px;
`;

const sliderIcon = css`
  min-width: 34px;
`;

/**
 * The speaker volume slider, with a mute button and, when there's more than one output, an arrow
 * that opens the output picker below it. Hidden without a speaker. Fades while another control's
 * drawer is open.
 */
export function VolumeSlider(props: {
  outputsOpen: boolean;
  dimmed: boolean;
  onToggleOutputs: () => void;
}) {
  const result = useAtomValue(audioState);
  const [volumeChange, setVolume] = useAtom(setSpeakerVolume);
  const toggleMute = useAtomSet(toggleSpeakerMute);
  const setOutput = useAtomSet(setDefaultOutput);

  if (!AsyncResult.isSuccess(result) || result.value.speaker === null) {
    return null;
  }

  const { speaker, outputs } = result.value;

  return (
    <>
      <GtkBox spacing={6} marginTop={12} cssClasses={cx(props.dimmed && dimmed)}>
        <GtkButton
          iconName={speakerOsd(speaker).iconName}
          accessibleLabel="Mute"
          cssClasses={["flat", iconButton]}
          onClicked={() => toggleMute()}
        />
        <LevelSlider
          label="Volume"
          // GNOME's slider drops to empty while muted, and stops at 100%.
          value={speaker.muted ? 0 : Math.min(1, speaker.volume)}
          changing={volumeChange.waiting}
          onChange={setVolume}
        />
        {outputs.length > 1 && (
          <GtkButton
            iconName="go-next-symbolic"
            accessibleLabel="Sound Output"
            cssClasses={["flat", iconButton]}
            onClicked={props.onToggleOutputs}
          />
        )}
      </GtkBox>
      <Drawer
        open={props.outputsOpen && outputs.length > 1}
        title="Sound Output"
        iconName="audio-speakers-symbolic"
        active={!speaker.muted}
      >
        {outputs.map((output) => (
          <DrawerRow
            key={output.id}
            label={output.description}
            checked={output.id === speaker.id}
            onClicked={() => setOutput(output.id)}
          />
        ))}
      </Drawer>
    </>
  );
}

/**
 * The screen brightness slider. Hidden on machines without a backlight, like most desktops. Fades
 * while a drawer is open.
 */
export function BrightnessSlider(props: { dimmed: boolean }) {
  const result = useAtomValue(brightnessLevel);
  const [levelChange, setLevel] = useAtom(setBrightnessLevel);
  const level = AsyncResult.getOrElse(result, () => null);

  if (level === null) {
    return null;
  }

  return (
    <GtkBox spacing={6} marginTop={12} cssClasses={cx(props.dimmed && dimmed)}>
      <GtkImage iconName="display-brightness-symbolic" cssClasses={[sliderIcon]} />
      <LevelSlider
        label="Brightness"
        value={level}
        // The level is read again after each change, so it stays stale until that's done too.
        changing={levelChange.waiting || result.waiting}
        onChange={setLevel}
      />
    </GtkBox>
  );
}

/**
 * A slider from 0 to 1. Only the user moving it calls `onChange`, never a new `value`, so updates
 * coming back from the system can't echo into another change. While a change is `changing`, the
 * slider stays where the user put it, so an older value arriving mid-drag doesn't pull it back.
 * Otherwise it follows `value`, so it never jumps back to an old drag when the next one starts.
 */
function LevelSlider(props: {
  label: string;
  value: number;
  changing: boolean;
  onChange: (value: number) => void;
}) {
  const [heldValue, setHeldValue] = useState(props.value);

  // Keeps up with changes from elsewhere, like the brightness keys, while nothing is changing.
  if (!props.changing && heldValue !== props.value) {
    setHeldValue(props.value);
  }

  return (
    <GtkScale
      hexpand
      drawValue={false}
      accessibleLabel={props.label}
      adjustment={
        <GtkAdjustment
          lower={0}
          upper={1}
          stepIncrement={0.05}
          pageIncrement={0.1}
          value={props.changing ? heldValue : props.value}
        />
      }
      onChangeValue={(_scroll, value) => {
        const level = Math.min(1, Math.max(0, value));
        setHeldValue(level);
        props.onChange(level);
        return false;
      }}
    />
  );
}
