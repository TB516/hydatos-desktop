import { NodeServices } from "@effect/platform-node";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import { screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Exit, FileSystem, Layer, Scope } from "effect";
import { expect, onTestFinished, test } from "vitest";
import {
  button,
  desktop,
  expectGone,
  openPanel,
  renderQuickSettings,
  tilePill,
} from "../../../../tests/fixtures/quick-settings.tsx";
import {
  desktop as desktopPeer,
  fakeTailscaled,
  fullTailnet,
  homeTailnet,
  iphone,
  mullvadDallas,
  nas,
  phone,
  workProfile,
} from "../../../../tests/fixtures/tailscale.ts";
import type { FakeTailnet } from "../../../../tests/fixtures/tailscale.ts";
import { Settings } from "../../../services/settings/settings.ts";
import { OPERATOR_HINT } from "./tailscale.tsx";

/** Starts the stand-in tailscaled for the test and renders Quick Settings talking to it. */
async function renderWithTailscale(tailnet: FakeTailnet, settings?: string) {
  const scope = Scope.makeUnsafe();
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));

  const { daemon, settingsPath } = await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const settingsPath = `${dir}/settings.jsonc`;

      if (settings !== undefined) {
        yield* fs.writeFileString(settingsPath, settings);
      }

      return { daemon: yield* fakeTailscaled(tailnet), settingsPath };
    }).pipe(Scope.provide(scope), Effect.provide(NodeServices.layer)),
  );

  await renderQuickSettings(desktop, {
    tailscaleSocket: daemon.socketPath,
    settings: Settings.layerAt({ userPath: settingsPath, systemPaths: [] }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  });

  return daemon;
}

/** Changes the stand-in's tailnet and announces it on the IPN bus. */
function announce(daemon: { readonly notify: Effect.Effect<void> }) {
  return Effect.runPromise(daemon.notify);
}

async function openDrawer() {
  await openPanel();
  await userEvent.click(await button("Tailscale menu"));
}

test("shows the tailnet while up, the exit node in use, and nothing while down", async () => {
  const daemon = await renderWithTailscale(fullTailnet());
  await openPanel();

  expect(await screen.findByText("Home Tailnet")).toBeVisible();
  expect(await tilePill("Tailscale")).toHaveClass("active");

  await userEvent.click(await button("Tailscale"));

  await waitFor(() => expect(screen.queryByText("Home Tailnet")).toBeNull());
  expect(await tilePill("Tailscale")).not.toHaveClass("active");
  expect(daemon.requests).toEqual([
    { method: "PATCH", path: "/prefs", body: { WantRunning: false, WantRunningSet: true } },
  ]);

  daemon.tailnet.wantRunning = true;
  daemon.tailnet.backendState = "Running";
  daemon.tailnet.exitNodeId = nas.ID;
  await announce(daemon);

  expect(await screen.findByText("Exit: nas")).toBeVisible();
});

test("hides the pill before logging in and without tailscaled", async () => {
  const daemon = await renderWithTailscale(homeTailnet());
  await openPanel();
  await button("Tailscale");

  daemon.tailnet.backendState = "NeedsLogin";
  await announce(daemon);
  await expectGone("Tailscale");

  daemon.tailnet.backendState = "Running";
  await announce(daemon);
  await button("Tailscale");

  await Effect.runPromise(daemon.stop);
  await expectGone("Tailscale");
});

test("leaves the pill out and skips tailscaled when the module is off", async () => {
  const daemon = await renderWithTailscale(homeTailnet(), '{ "modules": { "tailscale": false } }');
  await openPanel();

  // The panel's other controls have loaded by the time Lock shows.
  await button("Lock");
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Tailscale" })).toBeNull();
  expect(daemon.requestCount()).toBe(0);
});

test("copies an address to the clipboard and says so for a moment", async () => {
  await renderWithTailscale(homeTailnet());
  await openDrawer();

  // Online devices only.
  expect(await button("pixel-9")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "desktop" })).toBeNull();

  await userEvent.click(await button("framework"));

  expect(await screen.findByText("Copied")).toBeVisible();
  const clipboard = Gdk.Display.getDefault()?.getClipboard();
  expect(await clipboard?.readTextAsync()).toBe("100.64.0.1");

  // Clicking another peer while "Copied" is still up switches feedback immediately.
  await userEvent.click(await button("pixel-9"));
  expect(await clipboard?.readTextAsync()).toBe("100.64.0.3");
  expect(await screen.findByText("100.64.0.1")).toBeVisible();
  expect(screen.getAllByText("Copied")).toHaveLength(1);
  await waitFor(() => expect(screen.getByText("100.64.0.3")).toBeVisible(), { timeout: 3000 });
});

test("shows each device with a phone or computer icon by its OS", async () => {
  await renderWithTailscale({
    ...homeTailnet(),
    peers: [phone, iphone, { ...desktopPeer, Online: true }],
  });
  await openDrawer();

  const icons = await Promise.all(
    ["framework", "pixel-9", "iphone", "desktop"].map(async (name) => [
      name,
      await deviceIcon(name),
    ]),
  );

  // Linux, Android, iOS, and a device without an OS.
  expect(Object.fromEntries(icons)).toEqual({
    framework: "computer-symbolic",
    "pixel-9": "phone-symbolic",
    iphone: "phone-symbolic",
    desktop: "computer-symbolic",
  });
});

/** The icon name on the device row named `name`. */
async function deviceIcon(name: string): Promise<string | null | undefined> {
  const row = await button(name);
  const image = row.getFirstChild()?.getFirstChild();

  return image instanceof Gtk.Image ? image.getIconName() : undefined;
}

test("picks an exit node, Mullvad's by country, and allows LAN access through it", async () => {
  const daemon = await renderWithTailscale(fullTailnet());
  await openDrawer();

  expect(await button("None")).toBeVisible();
  // The NAS shows in Devices first, then as an exit node.
  const [, nasExitNode] = await screen.findAllByRole(Gtk.AccessibleRole.BUTTON, { name: "nas" });
  expect(nasExitNode).toBeEnabled();
  const pi = await button("raspberrypi");
  expect(pi).toHaveAccessibleState(Gtk.AccessibleState.DISABLED, true);
  expect(pi.getCanTarget()).toBe(false);
  expect(pi.getFocusable()).toBe(false);
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Allow LAN access" })).toBeNull();

  // One row per country, with Tokyo's offline node leaving Japan unpickable.
  await userEvent.click(await button("Mullvad"));
  const japan = await button("Japan");
  expect(japan).toHaveAccessibleState(Gtk.AccessibleState.DISABLED, true);
  expect(japan.getCanTarget()).toBe(false);
  expect(japan.getFocusable()).toBe(false);
  expect(await button("Sweden")).toBeEnabled();
  expect(screen.getAllByRole(Gtk.AccessibleRole.BUTTON, { name: "USA" })).toHaveLength(1);

  // Picks the country's best-ranked node, Dallas over New York.
  await userEvent.click(await button("USA"));
  expect(await screen.findByText("Exit: Dallas, USA")).toBeVisible();

  await userEvent.click(await button("Allow LAN access"));
  await waitFor(() => expect(daemon.tailnet.allowLanAccess).toBe(true));

  await userEvent.click(await button("None"));
  await expectGone("Allow LAN access");

  expect(daemon.requests.map((request) => "body" in request && request.body)).toEqual([
    { ExitNodeID: mullvadDallas.ID, ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true },
    { ExitNodeAllowLANAccess: true, ExitNodeAllowLANAccessSet: true },
    { ExitNodeID: "", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true },
  ]);
});

test("hides exit nodes when the tailnet has none, and profiles with one account", async () => {
  await renderWithTailscale(homeTailnet());
  await openDrawer();

  await button("framework");
  expect(screen.queryByText("Exit Node")).toBeNull();
  expect(screen.queryByText("Profiles")).toBeNull();
});

test("switches to another account", async () => {
  const daemon = await renderWithTailscale(fullTailnet());
  await openDrawer();

  await userEvent.click(await button(workProfile.DisplayName));

  await waitFor(() => expect(daemon.tailnet.currentProfileId).toBe(workProfile.ID));
  expect(daemon.requests).toEqual([{ method: "POST", path: `/profiles/${workProfile.ID}` }]);
  // The pill names the new tailnet, beside its row in the drawer.
  await waitFor(() => expect(screen.getAllByText("Work")).toHaveLength(2));
});

test("explains how to become the operator after tailscaled refuses a change", async () => {
  const daemon = await renderWithTailscale(homeTailnet());
  await openDrawer();
  expect(screen.queryByText(OPERATOR_HINT)).toBeNull();

  daemon.control.denyChanges = true;
  await userEvent.click(await button("Tailscale"));

  expect(await screen.findByText(OPERATOR_HINT)).toBeVisible();
  expect(await tilePill("Tailscale")).toHaveClass("active");
});
