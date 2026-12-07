// Driving the test worker's headless sway through its IPC socket, to add and remove monitors.

import * as Gdk from "@gtkx/gi/gdk";
import { waitFor } from "@gtkx/testing";
import { Schema } from "effect";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { assert, expect, onTestFinished } from "vitest";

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

const Outputs = Schema.Array(Schema.Struct({ name: Schema.String }));

function outputNames(): Array<string> {
  const outputs = Schema.decodeSync(Schema.fromJsonString(Outputs))(swaymsg("-t", "get_outputs"));
  return outputs.map((output) => output.name);
}

function gdkMonitor(connector: string): Gdk.Monitor | undefined {
  const monitors = Gdk.Display.getDefault()?.getMonitors();

  for (let index = 0; index < (monitors?.getNItems() ?? 0); index++) {
    const monitor = monitors?.getItem(index);

    if (monitor instanceof Gdk.Monitor && monitor.getConnector() === connector) {
      return monitor;
    }
  }

  return undefined;
}

/** Adds a headless monitor to the worker's sway for this test, and returns GDK's view of it. */
export async function addMonitor(): Promise<Gdk.Monitor> {
  const before = new Set(outputNames());
  swaymsg("create_output");

  const connector = outputNames().find((name) => !before.has(name));

  if (connector === undefined) {
    throw new Error("create_output added no output");
  }

  // Registered before waiting on GDK, so a timeout still removes the output, and waits for GDK to
  // drop it, so the next test doesn't see it.
  onTestFinished(async () => {
    swaymsg("output", connector, "unplug");
    await waitFor(() => expect(gdkMonitor(connector)).toBeUndefined());
  });

  return waitFor(() => {
    const monitor = gdkMonitor(connector);
    assert(monitor, `GDK has no monitor for ${connector}`);
    return monitor;
  });
}

export function firstMonitor(): Gdk.Monitor {
  const monitor = Gdk.Display.getDefault()?.getMonitors().getItem(0);

  if (!(monitor instanceof Gdk.Monitor)) {
    throw new Error("The worker's sway has no monitor");
  }

  return monitor;
}
