import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Adw from "@gtkx/gi/adw";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import {
  act,
  fireEvent,
  queryController,
  render,
  screen,
  userEvent,
  waitFor,
  within,
} from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { InstalledApps } from "../../services/launcher/apps.ts";
import type { DesktopApp } from "../../services/launcher/apps.ts";
import { Launcher, LaunchFailed } from "../../services/launcher/launcher.ts";
import { AppUsage } from "../../services/launcher/usage.ts";
import { Notifications } from "../../services/notifications/notifications.ts";
import type { DesktopNotification } from "../../services/notifications/notifications.ts";
import { toggleLauncher } from "../../state/launcher.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { LauncherWindow } from "./launcher-window.tsx";
import { waitForCollected } from "../../../tests/fixtures/gc.ts";
import { defaultSettingsLayer } from "../../../tests/fixtures/settings.ts";

const placeholder = "Search apps…";

const sampleApps: ReadonlyArray<DesktopApp> = [
  {
    appId: "com.mitchellh.ghostty.desktop",
    name: "Ghostty",
    genericName: "Terminal",
    description: "A terminal emulator",
    keywords: ["terminal", "tty"],
    icon: "com.mitchellh.ghostty",
  },
  {
    appId: "org.mozilla.firefox.desktop",
    name: "Firefox",
    genericName: "Web Browser",
    description: "Browse the World Wide Web",
    keywords: ["internet", "www"],
    icon: "firefox",
  },
  {
    appId: "org.gnome.Nautilus.desktop",
    name: "Files",
    genericName: "File Manager",
    description: "Access and organize files",
    keywords: ["folder", "manager"],
    icon: "org.gnome.Nautilus",
  },
  {
    appId: "org.gnome.Firmware.desktop",
    name: "Firmware",
    genericName: null,
    description: "Install firmware on devices",
    keywords: [],
    icon: null,
  },
];

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "hydatos-launcher-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

let toggle: () => void = () => {};

/** Stands in for the compositor keybind that runs `hydatos-shell launcher toggle`. */
function Keybind() {
  const toggleLauncherAtom = useAtomSet(toggleLauncher);
  toggle = () => toggleLauncherAtom();
  return null;
}

// Stand-ins: InstalledApps, because the worker lists the host's real apps, which differ between
// machines; Launcher and Notifications, until the system tier provides a real systemd user
// manager and notification store, as in the command menu's test. Usage is the real AppUsage on a
// temporary file.
async function renderLauncher(
  overrides: {
    launchApp?: Launcher["Service"]["launchApp"];
    sendNotification?: Notifications["Service"]["send"];
  } = {},
) {
  const appsLayer = Layer.succeed(
    InstalledApps,
    InstalledApps.of({ list: Effect.succeed(sampleApps) }),
  );
  const launcherLayer = Layer.succeed(
    Launcher,
    Launcher.of({
      launchApp: overrides.launchApp ?? (() => Effect.void),
      runCommand: () => Effect.void,
      defaultMenuEntries: Effect.succeed([]),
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
  const usageLayer = AppUsage.layerAt(join(directory, "app-usage.json")).pipe(
    Layer.provide(NodeServices.layer),
  );

  await render(
    <RegistryProvider
      initialValues={[
        [
          shellRuntime.layer,
          Layer.mergeAll(
            appsLayer,
            launcherLayer,
            notificationsLayer,
            usageLayer,
            defaultSettingsLayer,
          ),
        ],
      ]}
    >
      <Keybind />
      <LauncherWindow />
    </RegistryProvider>,
  );
}

async function openLauncher() {
  await act(() => toggle());
  const entry = await screen.findByPlaceholderText(placeholder);
  await waitFor(() => expect(entry).toHaveFocus());
  await screen.findAllByRole(Gtk.AccessibleRole.BUTTON);

  return entry;
}

async function waitForClosed() {
  await waitFor(() => expect(screen.queryByPlaceholderText(placeholder)).toBeNull());
}

/** The names of the listed apps, top to bottom. */
function listedApps(): Array<string> {
  return screen
    .queryAllByRole(Gtk.AccessibleRole.BUTTON)
    .map(
      (row) =>
        sampleApps.find(
          (app) => screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: app.name }) === row,
        )?.name ?? "?",
    );
}

function row(name: string) {
  return screen.getByRole(Gtk.AccessibleRole.BUTTON, { name });
}

/** The scrolled window the results are listed in. */
function scrolledList() {
  let scroll: Gtk.Widget | null = row("Files");

  while (scroll !== null && !(scroll instanceof Gtk.ScrolledWindow)) {
    scroll = scroll.getParent();
  }

  if (!(scroll instanceof Gtk.ScrolledWindow)) {
    throw new Error("The launcher's list isn't scrolled");
  }

  return scroll;
}

test("opens listing apps by name until used, and the keybind closes it again", async () => {
  await renderLauncher();

  await openLauncher();
  expect(listedApps()).toEqual(["Files", "Firefox", "Firmware", "Ghostty"]);
  expect(row("Files")).toHaveClass("selected");

  await act(() => toggle());
  await waitForClosed();
});

test("typing filters the apps and highlights the matched letters, with a quiet empty state", async () => {
  await renderLauncher();
  const entry = await openLauncher();

  await userEvent.type(entry, "fire");
  await waitFor(() => expect(listedApps()[0]).toBe("Firefox"));
  expect(listedApps()).not.toContain("Ghostty");
  expect(within(row("Firefox")).getByText("Firefox")).toHaveObjectProperty(
    "label",
    expect.stringMatching(/^<span foreground="#[0-9a-f]{6}">Fire<\/span>fox$/),
  );

  await userEvent.clear(entry);
  await userEvent.type(entry, "web browser");
  await waitFor(() => expect(listedApps()).toEqual(["Firefox"]));

  // The entry sits in the card's padded box, inside the revealer that is the card.
  const card = entry.getParent()?.getParent() ?? null;
  const backdrop = card?.getParent() ?? null;
  const [, boundsWithResults] =
    card !== null && backdrop !== null ? card.computeBounds(backdrop) : [];

  await userEvent.type(entry, "zzz");
  expect(await screen.findByText("No matching apps")).toBeVisible();
  expect(listedApps()).toEqual([]);

  // Clearing the list must not collapse the grid column and snap the card to the left edge.
  await waitFor(() => {
    const [, boundsWhenEmpty] =
      card !== null && backdrop !== null ? card.computeBounds(backdrop) : [];
    expect(boundsWithResults?.getX()).toBeGreaterThan(0);
    expect(boundsWhenEmpty?.getX()).toBe(boundsWithResults?.getX());
  });
});

test("the list eases to each search's height, then lets go of it", async () => {
  await renderLauncher();
  const entry = await openLauncher();

  const list = scrolledList();
  const settled = () => {
    expect(list.getMinContentHeight()).toBe(-1);
    expect(list.getMaxContentHeight()).toBe(420);
  };
  const fullHeight = list.getHeight();

  await userEvent.type(entry, "web browser");
  await waitFor(() => {
    expect(listedApps()).toEqual(["Firefox"]);
    settled();
    expect(list.getHeight()).toBeLessThan(fullHeight);
  });

  await userEvent.clear(entry);
  await waitFor(() => {
    expect(listedApps()).toHaveLength(4);
    settled();
    expect(list.getHeight()).toBe(fullHeight);
  });
});

test("lets go of each search's resize once the next one replaces it or the launcher closes", async () => {
  // Nothing else reaches a resize, so this holds each resize's target weakly as it's made, which
  // only its resize holds.
  const resizeTargets: Array<WeakRef<Adw.CallbackAnimationTarget>> = [];
  const newTarget = Adw.CallbackAnimationTarget.new;
  Adw.CallbackAnimationTarget.new = (callback) => {
    const target = newTarget(callback);
    resizeTargets.push(new WeakRef(target));
    return target;
  };
  onTestFinished(() => {
    Adw.CallbackAnimationTarget.new = newTarget;
  });
  await renderLauncher();

  // Each keystroke eases the list to its new height. Typed in a function of its own, so the
  // entry isn't held here.
  await (async () => {
    await userEvent.type(await openLauncher(), "web browser");
    await waitFor(() => expect(listedApps()).toEqual(["Firefox"]));
  })();

  // The card keeps hold of its latest resize until it closes.
  expect(resizeTargets.length).toBeGreaterThan(1);

  for (const target of resizeTargets.slice(0, -1)) {
    await waitForCollected(target);
  }

  await act(() => toggle());
  await waitForClosed();

  for (const target of resizeTargets) {
    await waitForCollected(target);
  }
});

test("arrows, Tab and Ctrl+N/P move the selection while typing continues, and Enter launches", async () => {
  const launchApp = vi.fn(() => Effect.void);
  await renderLauncher({ launchApp });
  const entry = await openLauncher();

  await userEvent.type(entry, "fi");
  await waitFor(() => expect(listedApps()).toEqual(["Files", "Firefox", "Firmware"]));

  await userEvent.keyboard("{ArrowDown}");
  expect(row("Firefox")).toHaveClass("selected");
  await userEvent.keyboard("{Tab}");
  expect(row("Firmware")).toHaveClass("selected");
  await userEvent.keyboard("{Control>}n{/Control}");
  expect(row("Files")).toHaveClass("selected");
  await userEvent.keyboard("{ArrowUp}");
  expect(row("Firmware")).toHaveClass("selected");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await userEvent.keyboard("{Control>}p{/Control}");
  expect(row("Files")).toHaveClass("selected");
  await userEvent.keyboard("{ArrowDown}");
  expect(entry).toHaveFocus();

  // Typing more starts the selection over at the best match.
  await userEvent.type(entry, "r");
  await waitFor(() => expect(row("Firefox")).toHaveClass("selected"));
  await userEvent.keyboard("{ArrowDown}");
  expect(row("Firmware")).toHaveClass("selected");

  await userEvent.type(entry, "{Enter}");
  await waitForClosed();
  await waitFor(() =>
    expect(launchApp).toHaveBeenCalledExactlyOnceWith("org.gnome.Firmware.desktop"),
  );

  // The launch counts towards its frecency, so it's listed first next time.
  await openLauncher();
  expect(listedApps()).toEqual(["Firmware", "Files", "Firefox", "Ghostty"]);
});

test("clicking an app launches it, and a failed launch is reported as a notification", async () => {
  const sent: Array<DesktopNotification> = [];
  await renderLauncher({
    launchApp: () => Effect.fail(new LaunchFailed({ message: "app not found" })),
    sendNotification: (notification) =>
      Effect.sync(() => {
        sent.push(notification);
      }),
  });
  await openLauncher();

  await userEvent.click(row("Ghostty"));

  await waitForClosed();
  await waitFor(() =>
    expect(sent).toEqual([
      {
        summary: "Ghostty failed to start",
        body: "app not found",
        iconName: "dialog-error-symbolic",
      },
    ]),
  );

  // A failed launch doesn't boost the app's frecency.
  await openLauncher();
  expect(listedApps()).toEqual(["Files", "Firefox", "Firmware", "Ghostty"]);
});

test("Escape and clicks outside the card close it, and clicks inside it don't", async () => {
  await renderLauncher();
  await openLauncher();

  await userEvent.keyboard("{Escape}");
  await waitForClosed();

  const entry = await openLauncher();
  // The entry sits in the card's padded box, inside the revealer that is the card.
  const card = entry.getParent()?.getParent() ?? null;
  const backdrop = card?.getParent() ?? null;
  const click = backdrop === null ? null : queryController(backdrop, Gtk.GestureClick);
  const [, cardBounds] = card !== null && backdrop !== null ? card.computeBounds(backdrop) : [];

  if (click === null || cardBounds === undefined) {
    throw new Error("The launcher has no card or backdrop click");
  }

  // In the card's left padding, then in the top left corner of the screen, well outside it.
  await fireEvent(
    click,
    "pressed",
    1,
    cardBounds.getX() + 6,
    cardBounds.getY() + cardBounds.getHeight() / 2,
  );
  expect(screen.getByPlaceholderText(placeholder)).toBeVisible();
  await fireEvent(click, "pressed", 1, 2, 2);
  await waitForClosed();
});

test("Escape closes it once let go, so the window under it never gets the key", async () => {
  await renderLauncher();
  await openLauncher();

  await userEvent.keyboard("{Escape>}");
  expect(screen.getByPlaceholderText(placeholder)).toBeVisible();

  await userEvent.keyboard("{/Escape}");
  await waitForClosed();
});

test("each opening starts with an empty search", async () => {
  await renderLauncher();
  const entry = await openLauncher();

  await userEvent.type(entry, "ghost");
  await waitFor(() => expect(listedApps()).toEqual(["Ghostty"]));
  await act(() => toggle());
  await waitForClosed();

  const reopened = await openLauncher();
  expect(reopened).toHaveDisplayValue("");
  expect(listedApps()).toEqual(["Files", "Firefox", "Firmware", "Ghostty"]);
});

test("closes when keyboard focus moves away", async () => {
  await renderLauncher();
  await openLauncher();

  const other = new Gtk.Window();
  LayerShell.initForWindow(other);
  LayerShell.setLayer(other, LayerShell.Layer.OVERLAY);
  LayerShell.setKeyboardMode(other, LayerShell.KeyboardMode.EXCLUSIVE);
  onTestFinished(() => other.destroy());
  other.present();

  await waitForClosed();
});
