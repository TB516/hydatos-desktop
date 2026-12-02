// A temporary $XDG_DATA_HOME, so tests can install apps without touching the real one. GLib
// reads the variable once, when GTK first starts, so a test file imports this before anything
// that loads GTK.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/** The test file's own data folder, removed once its tests finish. */
export const dataHome = mkdtempSync(join(tmpdir(), "hydatos-data-home-"));
process.env.XDG_DATA_HOME = dataHome;

afterAll(() => {
  rmSync(dataHome, { recursive: true, force: true });
});
