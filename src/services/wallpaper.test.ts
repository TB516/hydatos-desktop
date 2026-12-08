import { NodeServices } from "@effect/platform-node";
import { assert, expect, it } from "@effect/vitest";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import { Effect, Fiber, FileSystem } from "effect";
import { loadWallpaperTexture } from "./wallpaper.ts";

/** Writes a real 3×2 RGBA PNG of one color with transparency to `path`. */
function writeRgbaPng(path: string, rgba: ReadonlyArray<number>) {
  const pixels = new Uint8Array(3 * 2 * 4).map((_, index) => rgba[index % 4] ?? 0);
  const texture = Gdk.MemoryTexture.new(
    3,
    2,
    Gdk.MemoryFormat.R8G8B8A8,
    new GLib.Bytes(pixels),
    12,
  );
  expect(texture.saveToPng(path)).toBe(true);
}

/** Writes an opaque 3×2 RGB PNG (9-byte rows, exercising 3-channel stride padding) to `path`. */
function writeRgbPng(path: string, rgb: ReadonlyArray<number>) {
  const pixels = new Uint8Array(3 * 2 * 3).map((_, index) => rgb[index % 3] ?? 0);
  const texture = Gdk.MemoryTexture.new(3, 2, Gdk.MemoryFormat.R8G8B8, new GLib.Bytes(pixels), 9);
  expect(texture.saveToPng(path)).toBe(true);
}

/** The first pixel of `texture`, unpremultiplied. */
function firstPixel(texture: Gdk.Texture): Array<number> {
  const downloader = Gdk.TextureDownloader.new(texture);
  downloader.setFormat(Gdk.MemoryFormat.R8G8B8A8);
  const [bytes] = downloader.downloadBytes();

  return Array.from((bytes.getData() ?? []).slice(0, 4));
}

it.live("decodes RGBA and opaque odd-width RGB images off the main thread", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const rgbaPath = `${dir}/rgba.png`;
    const rgbPath = `${dir}/rgb.png`;
    writeRgbaPng(rgbaPath, [0x20, 0x80, 0xff, 0x80]);
    writeRgbPng(rgbPath, [0x10, 0x40, 0xc0]);

    const decoding = yield* Effect.forkChild(loadWallpaperTexture(rgbaPath));
    // Let the child start its async GIO read; it should still be pending on the worker thread.
    yield* Effect.yieldNow;
    expect(decoding.pollUnsafe()).toBeUndefined();

    const rgbaTexture = yield* Fiber.join(decoding);
    assert(rgbaTexture !== null);
    expect(rgbaTexture.getWidth()).toBe(3);
    expect(rgbaTexture.getHeight()).toBe(2);
    expect(firstPixel(rgbaTexture)).toEqual([0x20, 0x80, 0xff, 0x80]);

    const rgbTexture = yield* loadWallpaperTexture(rgbPath);
    assert(rgbTexture !== null);
    expect(rgbTexture.getWidth()).toBe(3);
    expect(rgbTexture.getHeight()).toBe(2);
    expect(firstPixel(rgbTexture)).toEqual([0x10, 0x40, 0xc0, 0xff]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("gives null for a missing or broken image", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/broken.png`, "not an image");

    expect(yield* loadWallpaperTexture(`${dir}/missing.png`)).toBeNull();
    expect(yield* loadWallpaperTexture(`${dir}/broken.png`)).toBeNull();
  }).pipe(Effect.provide(NodeServices.layer)),
);
