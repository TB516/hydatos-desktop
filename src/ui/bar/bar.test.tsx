import { RegistryProvider } from "@effect/atom-react";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { act, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { useState } from "react";
import { expect, test } from "vitest";
import { Launcher } from "../../services/launcher/launcher.ts";
import { Notifications } from "../../services/notifications/notifications.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { Bar } from "./bar.tsx";
import { defaultSettingsLayer } from "../../../tests/fixtures/settings.ts";

// Stand-ins for Launcher and Notifications, as in the command menu's test, until the system tier
// provides a real systemd user manager and notification store.
const standIns = Layer.mergeAll(
  defaultSettingsLayer,
  Layer.succeed(
    Launcher,
    Launcher.of({
      launchApp: () => Effect.void,
      runCommand: () => Effect.void,
      defaultMenuEntries: Effect.succeed([
        {
          kind: "app",
          id: "files",
          label: "Files",
          iconName: "folder-symbolic",
          appId: "org.gnome.Nautilus.desktop",
        },
      ]),
    }),
  ),
  Layer.succeed(
    Notifications,
    Notifications.of({
      events: Stream.never,
      close: () => Effect.void,
      invokeAction: () => Effect.void,
      send: () => Effect.void,
    }),
  ),
);

function firstMonitor(): Gdk.Monitor {
  const monitor = Gdk.Display.getDefault()?.getMonitors().getItem(0);

  if (!(monitor instanceof Gdk.Monitor)) {
    throw new Error("the test display has no monitor");
  }

  return monitor;
}

let showBar: () => void = () => {};

/**
 * Mounts the bar once the test asks. Rendering waits for the window it renders to become active,
 * which the bar never does while it leaves the keyboard alone, so it comes after, as in the shell.
 */
function BarOnCue() {
  const [isShown, setIsShown] = useState(false);
  showBar = () => setIsShown(true);
  return isShown && <Bar monitor={firstMonitor()} edge="top" />;
}

function keyboardMode(widget: Gtk.Widget) {
  const window = widget.getRoot();

  if (!(window instanceof Gtk.Window)) {
    throw new Error("the bar's button isn't in a window");
  }

  return LayerShell.getKeyboardMode(window);
}

test("takes the keyboard only while a dropdown is open, and Escape still closes it", async () => {
  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, standIns]]}>
      <BarOnCue />
    </RegistryProvider>,
  );
  await act(() => showBar());
  const commands = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Commands" });
  expect(keyboardMode(commands)).toBe(LayerShell.KeyboardMode.NONE);

  await userEvent.click(commands);
  const files = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Files" });
  await waitFor(() => expect(keyboardMode(commands)).toBe(LayerShell.KeyboardMode.ON_DEMAND));

  await userEvent.keyboard(files, "{Escape}");
  await waitFor(() => expect(files).not.toBeVisible());
  await waitFor(() => expect(keyboardMode(commands)).toBe(LayerShell.KeyboardMode.NONE));
});
