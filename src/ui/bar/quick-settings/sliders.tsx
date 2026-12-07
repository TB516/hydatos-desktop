import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkAdjustment, GtkBox, GtkButton, GtkImage, GtkScale } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import {
  audioState,
  microphoneOsd,
  setDefaultInput,
  setDefaultOutput,
  setMicVolume,
  maxSpeakerVolume,
  setSpeakerVolume,
  speakerOsd,
  toggleMicMute,
  toggleSpeakerMute,
} from "../../../state/audio.ts";
import type { AudioDevice } from "../../../state/audio.ts";
import { brightnessLevel, setBrightnessLevel } from "../../../state/brightness.ts";
import { DimmableControl, Drawer, DrawerRow } from "./drawer.tsx";

const iconButton = css`
  min-width: 34px;
  min-height: 34px;
  padding: 0;
  border-radius: 999px;
`;

const sliderIcon = css`
  min-width: 34px;
`;

// Holds the picker arrow's place on a slider without one, so every slider's track ends on one line.
const arrowSlot = css`
  min-width: 34px;
`;

const warningSlider = css`
  & trough > highlight {
    background-color: var(--warning-color);
  }
`;

/**
 * The speaker volume slider, with a mute button and, when there's more than one output, an arrow
 * that opens the output picker below it. Hidden without a speaker. Fades while another control's
 * drawer is open, and a click or drag on it then closes that drawer. With `arrowSlot`, it keeps
 * the arrow's place even without one, to line up with a slider that has one.
 */
export function VolumeSlider(props: {
  outputsOpen: boolean;
  dimmed: boolean;
  arrowSlot: boolean;
  onToggleOutputs: () => void;
}) {
  const result = useAtomValue(audioState);
  const [volumeChange, setVolume] = useAtom(setSpeakerVolume);
  const toggleMute = useAtomSet(toggleSpeakerMute);
  const setOutput = useAtomSet(setDefaultOutput);
  const maxVolume = useAtomValue(maxSpeakerVolume);

  if (!AsyncResult.isSuccess(result) || result.value.speaker === null) {
    return null;
  }

  return (
    <AudioDeviceSlider
      label="Volume"
      muteLabel="Mute"
      pickerTitle="Sound Output"
      pickerIconName="audio-speakers-symbolic"
      device={result.value.speaker}
      devices={result.value.outputs}
      iconName={speakerOsd(result.value.speaker).iconName}
      maxVolume={maxVolume}
      changing={volumeChange.waiting}
      pickerOpen={props.outputsOpen}
      dimmed={props.dimmed}
      arrowSlot={props.arrowSlot}
      onToggleMute={() => toggleMute()}
      onChangeVolume={setVolume}
      onPick={setOutput}
      onTogglePicker={props.onToggleOutputs}
    />
  );
}

/**
 * The microphone volume slider, the speaker slider's twin, with the input picker below it. Shown
 * whenever there's a microphone, not only while an app records. Fades while another control's
 * drawer is open, and keeps the arrow's place with `arrowSlot`, like the speaker slider.
 */
export function MicrophoneSlider(props: {
  inputsOpen: boolean;
  dimmed: boolean;
  arrowSlot: boolean;
  onToggleInputs: () => void;
}) {
  const result = useAtomValue(audioState);
  const [volumeChange, setVolume] = useAtom(setMicVolume);
  const toggleMute = useAtomSet(toggleMicMute);
  const setInput = useAtomSet(setDefaultInput);

  if (!AsyncResult.isSuccess(result) || result.value.microphone === null) {
    return null;
  }

  return (
    <AudioDeviceSlider
      label="Microphone"
      muteLabel="Mute Microphone"
      pickerTitle="Sound Input"
      pickerIconName="audio-input-microphone-symbolic"
      device={result.value.microphone}
      devices={result.value.inputs}
      iconName={microphoneOsd(result.value.microphone).iconName}
      maxVolume={1}
      changing={volumeChange.waiting}
      pickerOpen={props.inputsOpen}
      dimmed={props.dimmed}
      arrowSlot={props.arrowSlot}
      onToggleMute={() => toggleMute()}
      onChangeVolume={setVolume}
      onPick={setInput}
      onTogglePicker={props.onToggleInputs}
    />
  );
}

/**
 * A device's volume slider with a mute button and, when there's more than one device to pick
 * from, an arrow that opens the picker below it.
 */
function AudioDeviceSlider(props: {
  label: string;
  muteLabel: string;
  pickerTitle: string;
  pickerIconName: string;
  device: AudioDevice;
  devices: ReadonlyArray<AudioDevice>;
  iconName: string;
  /** The slider's top, where 1 is 100%. */
  maxVolume: number;
  changing: boolean;
  pickerOpen: boolean;
  dimmed: boolean;
  arrowSlot: boolean;
  onToggleMute: () => void;
  onChangeVolume: (volume: number) => void;
  onPick: (id: number) => void;
  onTogglePicker: () => void;
}) {
  const { device, devices } = props;

  return (
    <>
      <DimmableControl dimmed={props.dimmed} marginTop={12}>
        <GtkBox spacing={6}>
          <GtkButton
            iconName={props.iconName}
            accessibleLabel={props.muteLabel}
            cssClasses={["flat", iconButton]}
            onClicked={props.onToggleMute}
          />
          <LevelSlider
            label={props.label}
            // GNOME's slider drops to empty while muted, and stops at its top.
            value={device.muted ? 0 : Math.min(props.maxVolume, device.volume)}
            max={props.maxVolume}
            changing={props.changing}
            onChange={props.onChangeVolume}
          />
          {devices.length > 1 ? (
            <GtkButton
              iconName="go-next-symbolic"
              accessibleLabel={props.pickerTitle}
              cssClasses={["flat", iconButton]}
              onClicked={props.onTogglePicker}
            />
          ) : (
            props.arrowSlot && <GtkBox cssClasses={[arrowSlot]} />
          )}
        </GtkBox>
      </DimmableControl>
      <Drawer
        open={props.pickerOpen}
        title={props.pickerTitle}
        iconName={props.pickerIconName}
        active={false}
      >
        {devices.map((choice) => (
          <DrawerRow
            key={choice.id}
            label={choice.description}
            iconName={props.pickerIconName}
            checked={choice.id === device.id}
            onClicked={() => props.onPick(choice.id)}
          />
        ))}
      </Drawer>
    </>
  );
}

/**
 * The screen brightness slider. Hidden on machines without a backlight, like most desktops. Fades
 * while a drawer is open, and a click or drag on it then closes that drawer. With `arrowSlot`, it
 * keeps the place of the audio sliders' picker arrow, to line up with them.
 */
export function BrightnessSlider(props: { dimmed: boolean; arrowSlot: boolean }) {
  const result = useAtomValue(brightnessLevel);
  const [levelChange, setLevel] = useAtom(setBrightnessLevel);
  const level = AsyncResult.getOrElse(result, () => null);

  if (level === null) {
    return null;
  }

  return (
    <DimmableControl dimmed={props.dimmed} marginTop={12}>
      <GtkBox spacing={6}>
        <GtkImage iconName="display-brightness-symbolic" cssClasses={[sliderIcon]} />
        <LevelSlider
          label="Brightness"
          value={level}
          // The level is read again after each change, so it stays stale until that's done too.
          changing={levelChange.waiting || result.waiting}
          onChange={setLevel}
        />
        {props.arrowSlot && <GtkBox cssClasses={[arrowSlot]} />}
      </GtkBox>
    </DimmableControl>
  );
}

/**
 * A slider from 0 to `max`, 1 unless given. Only the user moving it calls `onChange`, never a new
 * `value`, so updates coming back from the system can't echo into another change. While a change is
 * `changing`, the slider stays where the user put it, so an older value arriving mid-drag doesn't
 * pull it back. Otherwise it follows `value`, so it never jumps back to an old drag when the next
 * one starts. With `steps`, it snaps to that many even steps above 0, and only calls `onChange`
 * when the step changes. The steps aren't marked, since GTK's marks turn Adwaita's round knob into
 * a pointed one.
 */
export function LevelSlider(props: {
  label: string;
  value: number;
  changing: boolean;
  onChange: (value: number) => void;
  steps?: number;
  max?: number;
}) {
  const [heldValue, setHeldValue] = useState(props.value);
  const { steps, max = 1 } = props;

  // Keeps up with changes from elsewhere, like the brightness keys, while nothing is changing.
  if (!props.changing && heldValue !== props.value) {
    setHeldValue(props.value);
  }

  const shownValue = props.changing ? heldValue : props.value;

  return (
    <GtkScale
      hexpand
      drawValue={false}
      accessibleLabel={props.label}
      cssClasses={max > 1 && shownValue > 1 ? [warningSlider] : undefined}
      adjustment={
        <GtkAdjustment
          lower={0}
          upper={max}
          stepIncrement={steps === undefined ? 0.05 : Math.max(1 / steps, 0.05)}
          pageIncrement={steps === undefined ? 0.1 : Math.max(1 / steps, 0.05)}
          value={shownValue}
        />
      }
      onChangeValue={(scroll, value) => {
        const clamped = Math.min(max, Math.max(0, value));

        if (steps === undefined) {
          setHeldValue(clamped);
          props.onChange(clamped);
          return false;
        }

        // Handles the move itself, so the slider only ever rests on a step.
        const snapped = steppedLevel(scroll, clamped, shownValue, steps);

        if (snapped !== shownValue) {
          setHeldValue(snapped);
          props.onChange(snapped);
        }

        return true;
      }}
    />
  );
}

/**
 * Where a move from `current` to `value` lands on a slider with `steps` even steps above 0: the
 * nearest step. The arrow and Page keys always move at least one step, even when GTK's own step
 * rounds back to the current one, while a keyboard with many steps still moves several at a time.
 */
function steppedLevel(scroll: Gtk.ScrollType, value: number, current: number, steps: number) {
  const currentStep = Math.round(current * steps);
  const next = Math.round(value * steps);

  if (next !== currentStep) {
    return next / steps;
  }

  switch (scroll) {
    case Gtk.ScrollType.STEP_FORWARD:
    case Gtk.ScrollType.PAGE_FORWARD:
      return Math.min(steps, currentStep + 1) / steps;
    case Gtk.ScrollType.STEP_BACKWARD:
    case Gtk.ScrollType.PAGE_BACKWARD:
      return Math.max(0, currentStep - 1) / steps;
    default:
      return next / steps;
  }
}
