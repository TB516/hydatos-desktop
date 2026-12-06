import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { expect, test } from "vitest";
import {
  button,
  closePanel,
  headsetMic,
  internalMic,
  laptop,
  openPanel,
  renderQuickSettings,
} from "../../../../tests/fixtures/quick-settings.tsx";

test("reads the brightness again each time the panel opens", async () => {
  const controls = await renderQuickSettings(laptop);
  const brightness = () => screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Brightness" });

  await openPanel();
  expect(await brightness()).toHaveValue(0.5);
  await closePanel();

  controls.setBacklight(0.8);
  await openPanel();
  await waitFor(async () => expect(await brightness()).toHaveValue(0.8));
});

test("ends every slider's track on one line, with or without a picker arrow", async () => {
  await renderQuickSettings({ ...laptop, audio: { ...laptop.audio, inputs: [internalMic] } });
  await openPanel();

  const volume = await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Volume" });
  const panel = volume.getRoot();
  const trackEnd = (name: string) => {
    const slider = screen.getByRole(Gtk.AccessibleRole.SLIDER, { name });
    const [, bounds] = panel === null ? [] : slider.computeBounds(panel);
    return bounds === undefined ? null : bounds.getX() + bounds.getWidth();
  };

  expect(await button("Sound Output")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Sound Input" })).toBeNull();
  await waitFor(() => {
    const volumeEnd = trackEnd("Volume");
    expect(volumeEnd).toBeGreaterThan(0);
    expect(trackEnd("Microphone")).toBe(volumeEnd);
    expect(trackEnd("Brightness")).toBe(volumeEnd);
  });
});

test("controls the microphone and picks the default input", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  const microphone = await screen.findByRole(Gtk.AccessibleRole.SLIDER, { name: "Microphone" });
  expect(microphone).toHaveValue(0.7);
  await userEvent.slide(microphone, 0.25);
  await userEvent.click(await button("Mute Microphone"));

  await userEvent.click(await button("Sound Input"));
  await userEvent.click(await button("Headset Microphone"));

  await waitFor(() => {
    expect(controls.setMicVolume).toHaveBeenCalledExactlyOnceWith(0.25);
    expect(controls.toggleMicMute).toHaveBeenCalledOnce();
    expect(controls.setDefaultInput).toHaveBeenCalledExactlyOnceWith(headsetMic.id);
  });
});
