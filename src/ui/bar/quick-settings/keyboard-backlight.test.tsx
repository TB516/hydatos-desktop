import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { expect, test } from "vitest";
import {
  button,
  laptop,
  openPanel,
  renderQuickSettings,
  tilePill,
} from "../../../../tests/fixtures/quick-settings.tsx";

test("turns the keyboard backlight off, and sets it in the keyboard's steps", async () => {
  const controls = await renderQuickSettings(laptop);
  await openPanel();

  expect(await screen.findByText("33%")).toBeVisible();
  await userEvent.click(await button("Keyboard"));
  await waitFor(() => expect(controls.setKeyboardBacklight).toHaveBeenCalledExactlyOnceWith(0));
  await waitFor(async () => expect(await tilePill("Keyboard")).not.toHaveClass("active"));

  await userEvent.click(await button("Keyboard menu"));
  const slider = await screen.findByRole(Gtk.AccessibleRole.SLIDER, {
    name: "Keyboard Brightness",
  });
  expect(slider).toHaveValue(0);

  // 0.6 of 3 steps snaps to the second, which the slider holds while UPower has yet to report it.
  controls.keyboardBacklightReport.closeUnsafe();
  await userEvent.slide(slider, 0.6);
  await waitFor(() => expect(controls.setKeyboardBacklight).toHaveBeenLastCalledWith(2 / 3));
  expect(await screen.findByText("67%")).toBeVisible();
  expect(slider).toHaveValue(2 / 3);
  expect(await tilePill("Keyboard")).not.toHaveClass("active");

  // Then follows the reported level, which the tile now shows too.
  controls.keyboardBacklightReport.openUnsafe();
  await waitFor(async () => expect(await tilePill("Keyboard")).toHaveClass("active"));
  expect(screen.getAllByText("67%")).toHaveLength(2);
  expect(slider).toHaveValue(2 / 3);

  // An arrow key moves a whole step.
  slider.grabFocus();
  await userEvent.keyboard("{ArrowRight}");
  await waitFor(() => expect(controls.setKeyboardBacklight).toHaveBeenLastCalledWith(1));
  await waitFor(() => expect(slider).toHaveValue(1));
});
