// Before anything that loads GTK, so GIO finds the test app below.
import { dataHome } from "../../../../tests/fixtures/data-home.ts";
import { RegistryProvider } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { Launcher, LaunchFailed } from "../../../services/launcher/launcher.ts";
import type { MenuEntry } from "../../../services/launcher/launcher.ts";
import { Notifications } from "../../../services/notifications/notifications.ts";
import type { DesktopNotification } from "../../../services/notifications/notifications.ts";
import { Settings } from "../../../services/settings/settings.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { CommandMenu } from "./command-menu.tsx";
import { defaultSettingsLayer } from "../../../../tests/fixtures/settings.ts";

// An installed app with its icon at an absolute path.
const iconPath = join(dataHome, "icon-test.svg");
writeFileSync(iconPath, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>');
mkdirSync(join(dataHome, "applications"));
writeFileSync(
  join(dataHome, "applications", "hydatos-icon-test.desktop"),
  `[Desktop Entry]\nType=Application\nName=Icon Test\nExec=true\nIcon=${iconPath}\n`,
);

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
  settings?: string;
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

  const settingsLayer =
    overrides.settings === undefined ? defaultSettingsLayer : settingsFile(overrides.settings);

  await render(
    <RegistryProvider
      initialValues={[
        [shellRuntime.layer, Layer.mergeAll(launcherLayer, notificationsLayer, settingsLayer)],
      ]}
    >
      <CommandMenu />
    </RegistryProvider>,
  );
}

/** The real settings service, reading `contents` as the user's file and no OS file. */
function settingsFile(contents: string) {
  const directory = mkdtempSync(join(dataHome, "settings-"));
  const userPath = join(directory, "settings.jsonc");
  writeFileSync(userPath, contents);

  return Settings.layerAt({ userPath, systemPaths: [] }).pipe(Layer.provide(NodeServices.layer));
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

test("shows an app's own icon unless its entry sets one, or a generic icon without one", async () => {
  await renderMenu({
    settings: `{
      "commands": [
        { "label": "Own", "app": "hydatos-icon-test" },
        { "label": "Chosen", "app": "hydatos-icon-test", "icon": "starred-symbolic" },
        { "label": "Missing", "app": "hydatos-not-installed" }
      ]
    }`,
  });

  await openMenu();
  const own = await entryImage("Own");
  const chosen = await entryImage("Chosen");
  const missing = await entryImage("Missing");

  expect({
    own: own.getGicon()?.toString(),
    chosen: chosen.getIconName(),
    missing: missing.getIconName(),
  }).toEqual({
    own: iconPath,
    chosen: "starred-symbolic",
    missing: "application-x-executable-symbolic",
  });
});

/** The icon of the command menu entry named `label`. */
async function entryImage(label: string): Promise<Gtk.Image> {
  const button = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: label });
  const image = button.getFirstChild()?.getFirstChild();

  if (!(image instanceof Gtk.Image)) {
    throw new Error(`${label} has no icon`);
  }

  return image;
}
