import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { expect, test } from "vitest";
import {
  button,
  expectGone,
  laptop,
  openPanel,
  renderQuickSettings,
} from "../../../../tests/fixtures/quick-settings.tsx";

test("closes the panel before locking or running a power action", async () => {
  const controls = await renderQuickSettings(laptop);

  await openPanel();
  await userEvent.click(await button("Lock"));
  await expectGone("Lock");
  await waitFor(() => expect(controls.lock).toHaveBeenCalledOnce());

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Suspend"));
  await expectGone("Lock");
  await waitFor(() => expect(controls.suspend).toHaveBeenCalledOnce());
  // Suspending doesn't end the session, so it doesn't ask first.
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Cancel" })).toBeNull();
});

test("asks before restarting, powering off or logging out, and Cancel or Escape stops it", async () => {
  const controls = await renderQuickSettings(laptop);

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Restart…"));
  await expectGone("Lock");
  expect(
    await screen.findByText("The system will restart automatically in 60 seconds"),
  ).toBeVisible();
  expect(await button("Cancel")).toHaveFocus();
  await userEvent.click(await button("Cancel"));
  await expectGone("Cancel");

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Power Off…"));
  expect(
    await screen.findByText("The system will power off automatically in 60 seconds"),
  ).toBeVisible();
  // Aimed at the dialog, since the panel may still be fading out and take a stray key.
  await userEvent.keyboard(await button("Cancel"), "{Escape}");
  await expectGone("Cancel");

  expect(controls.reboot).not.toHaveBeenCalled();
  expect(controls.powerOff).not.toHaveBeenCalled();
});

test("runs the power action from the dialog's button", async () => {
  const controls = await renderQuickSettings(laptop);

  await openPanel();
  await userEvent.click(await button("Power"));
  await userEvent.click(await button("Log Out…"));
  expect(
    await screen.findByText("You will be logged out automatically in 60 seconds"),
  ).toBeVisible();
  await userEvent.click(await button("Log Out"));

  await expectGone("Cancel");
  await waitFor(() => expect(controls.logout).toHaveBeenCalledOnce());
});
