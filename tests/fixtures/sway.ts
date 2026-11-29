// Driving the test worker's headless sway through its IPC socket, to add and remove monitors.

import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// The plugin starts sway without setting SWAYSOCK, so find its socket in the runtime dir.
function swaySocket(): string {
  const runtimeDir = process.env.XDG_RUNTIME_DIR ?? "";
  const socket = readdirSync(runtimeDir).find((name) => /^sway-ipc\..*\.sock$/.test(name));

  if (socket === undefined) {
    throw new Error(`No sway IPC socket in ${runtimeDir}`);
  }

  return join(runtimeDir, socket);
}

/** Runs a `swaymsg` command against the worker's sway and returns its raw output. */
export function swaymsg(...args: Array<string>): string {
  return execFileSync("swaymsg", ["--socket", swaySocket(), "--raw", ...args], {
    encoding: "utf8",
  });
}
