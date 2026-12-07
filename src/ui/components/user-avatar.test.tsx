import * as Adw from "@gtkx/gi/adw";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen } from "@gtkx/testing";
import { rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { UserAvatar } from "./user-avatar.tsx";

// A home of the test's own, so the worker's user's `~/.face` is one the test writes.
vi.mock("@gtkx/gi/glib", async (importOriginal) => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const home = mkdtempSync(`${tmpdir()}/hydatos-avatar-home-`);

  return { ...(await importOriginal<typeof GLib>()), getHomeDir: () => home };
});

afterAll(() => rmSync(GLib.getHomeDir(), { recursive: true, force: true }));

// A 1px PNG, standing in for an account picture.
const pngPicture = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

let directory: string | undefined;

afterEach(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true });
    directory = undefined;
  }
});

async function renderAvatar(iconPath: string | null, username = "ada") {
  await render(<UserAvatar username={username} size="lg" iconPath={iconPath} />);
  const avatar = screen.getByRole(Gtk.AccessibleRole.IMG);
  expect(avatar).toBeInstanceOf(Adw.Avatar);

  return avatar instanceof Adw.Avatar ? avatar : null;
}

test("shows the account picture", async () => {
  directory = await mkdtemp(join(tmpdir(), "hydatos-avatar-"));
  const path = join(directory, "ada");
  await writeFile(path, pngPicture);

  const avatar = await renderAvatar(path);

  expect(avatar?.getCustomImage()).toBeInstanceOf(Gdk.Texture);
  expect(avatar?.getSize()).toBe(88);
});

test("falls back to the user's initials when the picture is missing", async () => {
  const avatar = await renderAvatar("/nonexistent/hydatos-avatar/ada");

  expect(avatar?.getCustomImage()).toBeNull();
  expect(avatar?.getShowInitials()).toBe(true);
  expect(avatar?.getText()).toBe("ada");
});

test("falls back to the account picture when the given one is in a home that isn't mounted", async () => {
  await writeFile(join(GLib.getHomeDir(), ".face"), pngPicture);

  const avatar = await renderAvatar("/nonexistent/home/.face", GLib.getUserName());

  expect(avatar?.getCustomImage()).toBeInstanceOf(Gdk.Texture);
});

test("shows only initials when told to, even with an account picture", async () => {
  await writeFile(join(GLib.getHomeDir(), ".face"), pngPicture);

  const avatar = await renderAvatar(null, GLib.getUserName());

  expect(avatar?.getCustomImage()).toBeNull();
});
