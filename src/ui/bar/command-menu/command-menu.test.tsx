import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { expect, test, vi } from "vitest";
import { Launcher, LaunchFailed, type MenuEntry } from "../../../services/launcher/launcher.ts";
import {
  type DesktopNotification,
  Notifications,
} from "../../../services/notifications/notifications.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { CommandMenu } from "./command-menu.tsx";
import { defaultSettingsLayer } from "../../../../tests/fixtures/settings.ts";

const sampleEntries: ReadonlyArray<MenuEntry> = [
  {
    kind: "app",
    id: "files",
    label: "Files",
    iconName: "folder-symbolic",
    appId: "org.gnome.Nautilus.desktop",
  },
  {
    kind: "command",
    id: "backup",
    label: "Backup",
    iconName: "drive-harddisk-symbolic",
    argv: ["backup-script", "--quick"],
  },
];

// Temporary stand-ins until the system test tier provides a real systemd user manager and
// milestone 3 provides our own queryable notification store.
async function renderMenu(overrides: {
  launchApp?: Launcher["Service"]["launchApp"];
  runCommand?: Launcher["Service"]["runCommand"];
  sendNotification?: Notifications["Service"]["send"];
}) {
  const launcherLayer = Layer.succeed(
    Launcher,
    Launcher.of({
      launchApp: overrides.launchApp ?? (() => Effect.void),
      runCommand: overrides.runCommand ?? (() => Effect.void),
      defaultMenuEntries: Effect.succeed(sampleEntries),
    }),
  );
  const notificationsLayer = Layer.succeed(
    Notifications,
    Notifications.of({
      events: Stream.never,
      close: () => Effect.void,
      invokeAction: () => Effect.void,
      send: overrides.sendNotification ?? (() => Effect.void),
    }),
  );

  await render(
    <RegistryProvider
      initialValues={[
        [
          shellRuntime.layer,
          Layer.mergeAll(launcherLayer, notificationsLayer, defaultSettingsLayer),
        ],
      ]}
    >
      <CommandMenu />
    </RegistryProvider>,
  );
}

function openMenu() {
  return userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Commands" }));
}

test("lists apps and commands and launches each through its own path", async () => {
  const launchApp = vi.fn(() => Effect.void);
  const runCommand = vi.fn(() => Effect.void);
  await renderMenu({ launchApp, runCommand });

  await openMenu();
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Files" }));
  expect(launchApp).toHaveBeenCalledExactlyOnceWith("org.gnome.Nautilus.desktop");

  await openMenu();
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Backup" }));
  expect(runCommand).toHaveBeenCalledExactlyOnceWith(["backup-script", "--quick"]);
});

test("reports failures as a desktop notification and shows nothing inside the menu", async () => {
  const sent: Array<DesktopNotification> = [];
  await renderMenu({
    runCommand: () => Effect.fail(new LaunchFailed({ message: "exit code 1" })),
    sendNotification: (notification) =>
      Effect.sync(() => {
        sent.push(notification);
      }),
  });

  await openMenu();
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Backup" }));

  await waitFor(() =>
    expect(sent).toEqual([
      {
        summary: "Backup failed",
        body: "exit code 1",
        iconName: "dialog-error-symbolic",
      },
    ]),
  );

  await openMenu();
  expect(screen.queryByText(/exit code 1/i)).toBeNull();
});
