import { RegistryProvider } from "@effect/atom-react";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { act, render, screen, waitFor } from "@gtkx/testing";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { useState } from "react";
import { assert, expect, onTestFinished, test } from "vitest";
import { addMonitor, firstMonitor } from "../../../tests/fixtures/sway.ts";
import type { Wallpaper } from "../../state/wallpaper.ts";
import { DesktopReveal } from "../components/desktop-fade-in.tsx";
import { WallpaperWindow } from "./wallpaper-window.tsx";

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "hydatos-wallpaper-window-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Writes a real 2×2 PNG of one color to `path`. */
function writePng(path: string, rgba: ReadonlyArray<number>) {
  const pixels = new Uint8Array(2 * 2 * 4).map((_, index) => rgba[index % 4] ?? 0);
  const texture = Gdk.MemoryTexture.new(
    2,
    2,
    Gdk.MemoryFormat.R8G8B8A8,
    new GLib.Bytes(pixels),
    2 * 4,
  );
  assert(texture.saveToPng(path));
}

/**
 * A named pipe standing in for an image that's slow to read: its decode waits until `finish`
 * writes the image, or the test ends and closes the pipe.
 */
async function slowImage(folder: string, name: string) {
  const path = join(folder, `${name}.png`);
  const image = join(folder, `${name}-image.png`);
  writePng(image, [0, 0, 0xff, 0xff]);
  execFileSync("mkfifo", [path]);

  return {
    wallpaper: { kind: "image", path, fit: "cover" } satisfies Wallpaper,
    /** Waits for the decode to start reading, so `finish` can write. */
    opened: async () => {
      const writer = await open(path, "w");
      onTestFinished(() => writer.close().catch(() => undefined));

      return {
        finish: async () => {
          await writer.write(readFileSync(image));
          await writer.close();
        },
      };
    },
  };
}

type Shown = { readonly monitor: Gdk.Monitor; readonly wallpaper: Wallpaper };

/**
 * Renders a desktop of wallpaper windows that fade in together, showing `shown` first and
 * returning a function that changes what it shows. The windows mount once render()'s harness
 * window has settled, so they never race it for activation (like bar.test).
 */
async function renderDesktop(shown: ReadonlyArray<Shown>, options?: { deadlineMs?: number }) {
  let show = (_next: ReadonlyArray<Shown>) => {};

  function Desktop() {
    const [current, setCurrent] = useState<ReadonlyArray<Shown>>([]);
    show = setCurrent;

    return (
      <DesktopReveal deadlineMs={options?.deadlineMs}>
        {current.map(({ monitor, wallpaper }) => (
          <WallpaperWindow key={monitor.getConnector()} monitor={monitor} wallpaper={wallpaper} />
        ))}
      </DesktopReveal>
    );
  }

  await render(
    <RegistryProvider>
      <Desktop />
    </RegistryProvider>,
  );
  await act(() => show(shown));

  return (next: ReadonlyArray<Shown>) => act(() => show(next));
}

/** Each mapped wallpaper window's opacity, by its monitor's connector. */
function wallpaperOpacities() {
  const opacities = new Map<string, number>();

  for (const window of Gtk.Window.listToplevels()) {
    if (
      window instanceof Gtk.Window &&
      window.getMapped() &&
      LayerShell.isLayerWindow(window) &&
      LayerShell.getNamespace(window) === "hydatos-wallpaper"
    ) {
      opacities.set(LayerShell.getMonitor(window)?.getConnector() ?? "", window.getOpacity());
    }
  }

  return Object.fromEntries(opacities);
}

test("keeps every monitor's wallpaper hidden until all have loaded, then shows them together", async () => {
  const first = firstMonitor();
  const second = await addMonitor();
  const folder = tempFolder();
  const fast = join(folder, "fast.png");
  writePng(fast, [0xff, 0, 0, 0xff]);
  const slow = await slowImage(folder, "slow");

  await renderDesktop(
    [
      { monitor: first, wallpaper: { kind: "image", path: fast, fit: "cover" } },
      { monitor: second, wallpaper: slow.wallpaper },
    ],
    { deadlineMs: 5000 },
  );
  const pipe = await slow.opened();

  // The first monitor's wallpaper is ready, but waits on the second's.
  await screen.findByRole(Gtk.AccessibleRole.IMG);
  await sleep(150);
  expect(wallpaperOpacities()).toEqual({
    [first.getConnector() ?? ""]: 0,
    [second.getConnector() ?? ""]: 0,
  });

  await pipe.finish();

  await waitFor(() =>
    expect(wallpaperOpacities()).toEqual({
      [first.getConnector() ?? ""]: 1,
      [second.getConnector() ?? ""]: 1,
    }),
  );
  expect(screen.getAllByRole(Gtk.AccessibleRole.IMG)).toHaveLength(2);
});

test("shows the desktop anyway once a wallpaper takes too long to load", async () => {
  const first = firstMonitor();
  const second = await addMonitor();
  const folder = tempFolder();
  const fast = join(folder, "fast.png");
  writePng(fast, [0xff, 0, 0, 0xff]);
  const slow = await slowImage(folder, "slow");
  const started = performance.now();

  await renderDesktop([
    { monitor: first, wallpaper: { kind: "image", path: fast, fit: "cover" } },
    { monitor: second, wallpaper: slow.wallpaper },
  ]);
  // Opened, so its decode is stuck reading, but never written.
  await slow.opened();

  await waitFor(() =>
    expect(wallpaperOpacities()).toEqual({
      [first.getConnector() ?? ""]: 1,
      [second.getConnector() ?? ""]: 1,
    }),
  );
  expect(performance.now() - started).toBeLessThan(2000);
  // The slow one shows the backdrop meanwhile.
  expect(screen.getAllByRole(Gtk.AccessibleRole.IMG)).toHaveLength(1);
});

test("fades in a monitor plugged in later on its own once its wallpaper loads", async () => {
  const first = firstMonitor();
  const folder = tempFolder();
  const fast = join(folder, "fast.png");
  writePng(fast, [0xff, 0, 0, 0xff]);
  const shownFirst: Shown = {
    monitor: first,
    wallpaper: { kind: "image", path: fast, fit: "cover" },
  };

  const show = await renderDesktop([shownFirst], { deadlineMs: 5000 });
  await waitFor(() => expect(wallpaperOpacities()).toEqual({ [first.getConnector() ?? ""]: 1 }));

  const second = await addMonitor();
  const slow = await slowImage(folder, "slow");
  await show([shownFirst, { monitor: second, wallpaper: slow.wallpaper }]);
  const pipe = await slow.opened();

  await sleep(150);
  expect(wallpaperOpacities()).toEqual({
    [first.getConnector() ?? ""]: 1,
    [second.getConnector() ?? ""]: 0,
  });

  await pipe.finish();

  await waitFor(() =>
    expect(wallpaperOpacities()).toEqual({
      [first.getConnector() ?? ""]: 1,
      [second.getConnector() ?? ""]: 1,
    }),
  );
});
