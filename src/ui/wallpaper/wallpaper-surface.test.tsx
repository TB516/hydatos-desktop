import { RegistryProvider } from "@effect/atom-react";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox } from "@gtkx/jsx/gtk";
import { render, screen, screenshot, waitFor } from "@gtkx/testing";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { assert, expect, onTestFinished, test } from "vitest";
import type { Wallpaper } from "../../state/wallpaper.ts";
import { WallpaperSurface } from "./wallpaper-surface.tsx";

/** The lock background, `--hydatos-lock-bg`, which shows when there's no wallpaper to show. */
const backdrop = [0x14, 0x14, 0x18, 0xff];

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "hydatos-wallpaper-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Writes a real `width`×`height` PNG of one color to `path`. */
function writePng(path: string, width: number, height: number, rgba: ReadonlyArray<number>) {
  const pixels = new Uint8Array(width * height * 4).map((_, index) => rgba[index % 4] ?? 0);
  const texture = Gdk.MemoryTexture.new(
    width,
    height,
    Gdk.MemoryFormat.R8G8B8A8,
    new GLib.Bytes(pixels),
    width * 4,
  );
  assert(texture.saveToPng(path));
}

function renderSurface(wallpaper: Wallpaper | null) {
  return render(<Surface wallpaper={wallpaper} />);
}

function Surface(props: { wallpaper: Wallpaper | null; instant?: boolean }) {
  return (
    <RegistryProvider>
      <GtkBox name="surface" widthRequest={40} heightRequest={30}>
        <WallpaperSurface wallpaper={props.wallpaper} instant={props.instant === true} />
      </GtkBox>
    </RegistryProvider>
  );
}

/** The color in the middle of what the surface shows on screen. */
async function shownColor(): Promise<Array<number>> {
  const shot = await screenshot(screen.getByName("surface"));
  const texture = Gdk.Texture.newFromBytes(new GLib.Bytes(Buffer.from(shot.data, "base64")));
  const downloader = Gdk.TextureDownloader.new(texture);
  downloader.setFormat(Gdk.MemoryFormat.R8G8B8A8);
  const [bytes, stride] = downloader.downloadBytes();
  const offset = Math.floor(shot.height / 2) * stride + Math.floor(shot.width / 2) * 4;

  return Array.from((bytes.getData() ?? []).slice(offset, offset + 4));
}

test("shows an image file with its fit, and changes the fit in place", async () => {
  const path = join(tempFolder(), "wallpaper.png");
  writePng(path, 4, 2, [0, 0xff, 0, 0xff]);

  const { rerender } = await renderSurface({ kind: "image", path, fit: "contain" });

  const picture = await screen.findByRole(Gtk.AccessibleRole.IMG, { as: Gtk.Picture });
  expect(picture.getPaintable()?.getIntrinsicWidth()).toBe(4);
  expect(picture.getPaintable()?.getIntrinsicHeight()).toBe(2);
  expect(picture.getContentFit()).toBe(Gtk.ContentFit.CONTAIN);
  expect(await shownColor()).toEqual([0, 0xff, 0, 0xff]);

  await rerender(<Surface wallpaper={{ kind: "image", path, fit: "fill" }} />);

  expect(screen.getByRole(Gtk.AccessibleRole.IMG, { as: Gtk.Picture })).toBe(picture);
  expect(picture.getContentFit()).toBe(Gtk.ContentFit.FILL);
});

test("shows a solid color, and switches between colors and images", async () => {
  const path = join(tempFolder(), "wallpaper.png");
  writePng(path, 2, 2, [0, 0, 0xff, 0xff]);

  const { rerender } = await renderSurface({ kind: "color", color: "#ff0000" });

  await waitFor(async () => expect(await shownColor()).toEqual([0xff, 0, 0, 0xff]));
  expect(screen.queryByRole(Gtk.AccessibleRole.IMG)).toBeNull();

  await rerender(<Surface wallpaper={{ kind: "image", path, fit: "cover" }} />);
  await waitFor(async () => expect(await shownColor()).toEqual([0, 0, 0xff, 0xff]));

  await rerender(<Surface wallpaper={{ kind: "color", color: "#0f0" }} />);
  await waitFor(async () => expect(await shownColor()).toEqual([0, 0xff, 0, 0xff]));
  await waitFor(() => expect(screen.queryByRole(Gtk.AccessibleRole.IMG)).toBeNull());
});

test("falls back to the lock background for a missing or broken image, or no wallpaper", async () => {
  const folder = tempFolder();
  const broken = join(folder, "broken.png");
  writeFileSync(broken, "not an image");

  const { rerender } = await renderSurface({
    kind: "image",
    path: join(folder, "missing.png"),
    fit: "cover",
  });

  await waitFor(async () => expect(await shownColor()).toEqual(backdrop));
  expect(screen.queryByRole(Gtk.AccessibleRole.IMG)).toBeNull();

  await rerender(<Surface wallpaper={{ kind: "image", path: broken, fit: "cover" }} />);
  expect(await shownColor()).toEqual(backdrop);
  expect(screen.queryByRole(Gtk.AccessibleRole.IMG)).toBeNull();

  await rerender(<Surface wallpaper={null} />);
  expect(await shownColor()).toEqual(backdrop);
});

test("crossfades to a new wallpaper and drops the old layer when animations are on", async () => {
  const folder = tempFolder();
  const first = join(folder, "first.png");
  const second = join(folder, "second.png");
  writePng(first, 2, 2, [0xff, 0, 0, 0xff]);
  writePng(second, 2, 2, [0, 0, 0xff, 0xff]);

  const { rerender } = await render(
    <Surface wallpaper={{ kind: "image", path: first, fit: "cover" }} />,
    {
      areAnimationsEnabled: true,
    },
  );
  await waitFor(async () => expect(await shownColor()).toEqual([0xff, 0, 0, 0xff]));

  await rerender(<Surface wallpaper={{ kind: "image", path: second, fit: "cover" }} />);
  await waitFor(
    async () => {
      expect(screen.getAllByRole(Gtk.AccessibleRole.IMG)).toHaveLength(1);
      expect(await shownColor()).toEqual([0, 0, 0xff, 0xff]);
    },
    { timeout: 3000 },
  );
});

test("shows the first image straight away while instant, and crossfades to the next once not", async () => {
  const folder = tempFolder();
  const first = join(folder, "first.png");
  const firstImage = join(folder, "first-image.png");
  const second = join(folder, "second.png");
  writePng(firstImage, 2, 2, [0xff, 0, 0, 0xff]);
  writePng(second, 2, 2, [0, 0, 0xff, 0xff]);
  // Held open until the surface is on screen, since an unmapped stack never crossfades anyway.
  execFileSync("mkfifo", [first]);

  const { rerender } = await render(
    <Surface wallpaper={{ kind: "image", path: first, fit: "cover" }} instant />,
    { areAnimationsEnabled: true },
  );
  const writer = await open(first, "w");
  onTestFinished(() => writer.close().catch(() => undefined));
  expect(await shownColor()).toEqual(backdrop);
  await writer.write(readFileSync(firstImage));
  await writer.close();

  // A crossfade would still mostly show the backdrop here.
  await screen.findByRole(Gtk.AccessibleRole.IMG);
  expect(await shownColor()).toEqual([0xff, 0, 0, 0xff]);

  await rerender(<Surface wallpaper={{ kind: "image", path: second, fit: "cover" }} />);

  // The old image stays while the new one fades in over it.
  await waitFor(() => expect(screen.getAllByRole(Gtk.AccessibleRole.IMG)).toHaveLength(2));
  await waitFor(
    async () => {
      expect(screen.getAllByRole(Gtk.AccessibleRole.IMG)).toHaveLength(1);
      expect(await shownColor()).toEqual([0, 0, 0xff, 0xff]);
    },
    { timeout: 3000 },
  );
});

test("shows the backdrop while an image decodes, and never lets a slower old one replace a newer one", async () => {
  const folder = tempFolder();
  const slow = join(folder, "slow.png");
  const fast = join(folder, "fast.png");
  const slowImage = join(folder, "slow-image.png");
  writePng(slowImage, 2, 2, [0xff, 0, 0, 0xff]);
  writePng(fast, 2, 2, [0, 0, 0xff, 0xff]);
  // Reading a named pipe waits until something writes to it, which holds the first decode open.
  execFileSync("mkfifo", [slow]);

  const { rerender } = await renderSurface({ kind: "image", path: slow, fit: "cover" });
  // Opening the pipe waits for the decode to start reading it.
  const writer = await open(slow, "w");
  onTestFinished(() => writer.close());

  expect(await shownColor()).toEqual(backdrop);

  await rerender(<Surface wallpaper={{ kind: "image", path: fast, fit: "cover" }} />);
  await waitFor(async () => expect(await shownColor()).toEqual([0, 0, 0xff, 0xff]));

  // The first decode may already be cancelled and have stopped reading.
  await writer.write(readFileSync(slowImage)).catch(() => undefined);
  await writer.close();
  await sleep(200);

  expect(await shownColor()).toEqual([0, 0, 0xff, 0xff]);
  expect(screen.getAllByRole(Gtk.AccessibleRole.IMG)).toHaveLength(1);
});
