// Shell tests: the built shell against the test worker's headless sway, with monitors added
// and removed through sway's IPC socket.

import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { afterAll, assert, beforeAll, expect, test } from "vitest";
import { swaymsg } from "./fixtures/sway.ts";

const projectRoot = join(import.meta.dirname, "..");
const buildDir = join(projectRoot, ".cache", "shell-build");

const Rect = Schema.Struct({ y: Schema.Finite });
const Outputs = Schema.Array(
  Schema.Struct({ name: Schema.String, active: Schema.Boolean, rect: Rect }),
);
const Workspaces = Schema.Array(
  Schema.Struct({ output: Schema.String, visible: Schema.Boolean, rect: Rect }),
);

/** Each active output's name, and whether its visible workspace leaves room for a bar. */
function reservedSpace(): Map<string, boolean> {
  const outputs = Schema.decodeSync(Schema.fromJsonString(Outputs))(swaymsg("-t", "get_outputs"));
  const workspaces = Schema.decodeSync(Schema.fromJsonString(Workspaces))(
    swaymsg("-t", "get_workspaces"),
  );
  const reserved = new Map<string, boolean>();

  for (const output of outputs.filter((output) => output.active)) {
    const workspace = workspaces.find(
      (workspace) => workspace.visible && workspace.output === output.name,
    );
    reserved.set(output.name, workspace !== undefined && workspace.rect.y > output.rect.y);
  }

  return reserved;
}

/** Creates a headless output and returns its name. */
function addOutput(): string {
  const before = new Set(reservedSpace().keys());
  swaymsg("create_output");

  const added = [...reservedSpace().keys()].find((name) => !before.has(name));

  if (added === undefined) {
    throw new Error("create_output added no output");
  }

  return added;
}

let shell: ChildProcess;
let shellLog = "";
// Empty config and state folders, so the shell has the built-in settings and starts fresh, never
// reading or writing the session's own.
let configHome: string;
let stateHome: string;

beforeAll(() => {
  execFileSync(join(projectRoot, "node_modules", ".bin", "gtkx"), ["build", "--out", buildDir], {
    cwd: projectRoot,
    stdio: "ignore",
  });

  // The worker's private bus stands in for the system bus too, so the shell never reaches the
  // host's logind (its LockedHint) or other system daemons.
  const privateBus = process.env.DBUS_SESSION_BUS_ADDRESS;
  assert(privateBus, "The test worker has no private D-Bus");

  configHome = mkdtempSync(join(tmpdir(), "hydatos-shell-config-"));
  stateHome = mkdtempSync(join(tmpdir(), "hydatos-shell-state-"));
  shell = spawn(process.execPath, [join(buildDir, "bundle.mjs")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      XDG_CONFIG_DIRS: configHome,
      XDG_STATE_HOME: stateHome,
      DBUS_SYSTEM_BUS_ADDRESS: privateBus,
    },
  });
  shell.stdout?.on("data", (chunk: Buffer) => (shellLog += chunk.toString()));
  shell.stderr?.on("data", (chunk: Buffer) => (shellLog += chunk.toString()));
}, 120_000);

afterAll(() => {
  shell.kill();
  rmSync(configHome, { recursive: true, force: true });
  rmSync(stateHome, { recursive: true, force: true });
});

/** Waits until the active outputs are exactly `expected`, each with or without a bar. */
async function expectBars(expected: Record<string, boolean>) {
  await expect
    .poll(() => Object.fromEntries(reservedSpace()), { timeout: 10_000 })
    .toEqual(expected);
}

test("puts a bar on the monitor it starts with", async () => {
  await expectBars({ "HEADLESS-1": true });
});

test("keeps one bar on the first monitor, moving it when that monitor is unplugged", async () => {
  const second = addOutput();
  await expectBars({ "HEADLESS-1": true, [second]: false });

  swaymsg("output", "HEADLESS-1", "unplug");
  await expectBars({ [second]: true });
});

test("keeps running with no monitors, then puts a bar on the next one", async () => {
  for (const output of reservedSpace().keys()) {
    swaymsg("output", output, "unplug");
  }
  await expectBars({});

  const next = addOutput();
  await expectBars({ [next]: true });

  expect(shell.exitCode, shellLog).toBeNull();
});
