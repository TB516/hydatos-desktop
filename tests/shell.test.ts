// Shell tests: the built shell against the test worker's headless sway, with monitors added
// and removed through sway's IPC socket.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { afterAll, beforeAll, expect, test } from "vitest";

const projectRoot = join(import.meta.dirname, "..");
const buildDir = join(projectRoot, ".cache", "shell-build");

const Rect = Schema.Struct({ y: Schema.Finite });
const Outputs = Schema.Array(
  Schema.Struct({ name: Schema.String, active: Schema.Boolean, rect: Rect }),
);
const Workspaces = Schema.Array(
  Schema.Struct({ output: Schema.String, visible: Schema.Boolean, rect: Rect }),
);

// The plugin starts sway without setting SWAYSOCK, so find its socket in the runtime dir.
function swaySocket(): string {
  const runtimeDir = process.env.XDG_RUNTIME_DIR ?? "";
  const socket = readdirSync(runtimeDir).find((name) => /^sway-ipc\..*\.sock$/.test(name));

  if (socket === undefined) {
    throw new Error(`No sway IPC socket in ${runtimeDir}`);
  }

  return join(runtimeDir, socket);
}

function swaymsg(...args: Array<string>): string {
  return execFileSync("swaymsg", ["--socket", swaySocket(), "--raw", ...args], {
    encoding: "utf8",
  });
}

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

beforeAll(() => {
  execFileSync(join(projectRoot, "node_modules", ".bin", "gtkx"), ["build", "--out", buildDir], {
    cwd: projectRoot,
    stdio: "ignore",
  });

  shell = spawn(process.execPath, [join(buildDir, "bundle.mjs")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  shell.stdout?.on("data", (chunk: Buffer) => (shellLog += chunk.toString()));
  shell.stderr?.on("data", (chunk: Buffer) => (shellLog += chunk.toString()));
}, 120_000);

afterAll(() => {
  shell.kill();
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
