import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Launcher } from "./launcher.ts";

// GIO looks for apps in $XDG_DATA_HOME/applications, which is the real one in test workers.
// Point it at a temporary folder before GIO first looks, so the test never touches it. The
// launched app's scope goes to the worker's private bus, where there is no systemd to take it.
const dataHome = mkdtempSync(join(tmpdir(), "hydatos-launcher-"));
process.env.XDG_DATA_HOME = dataHome;

afterAll(() => {
  rmSync(dataHome, { recursive: true, force: true });
});

test("launches apps with stdin, stdout and stderr open on /dev/null", async () => {
  const report = join(dataHome, "fds");
  const script = join(dataHome, "report-fds.sh");
  writeFileSync(
    script,
    `#!/bin/sh\nreadlink /proc/$$/fd/0 /proc/$$/fd/1 /proc/$$/fd/2 > "${report}.tmp"\nmv "${report}.tmp" "${report}"\n`,
  );
  chmodSync(script, 0o755);
  mkdirSync(join(dataHome, "applications"));
  writeFileSync(
    join(dataHome, "applications", "hydatos-report-fds.desktop"),
    `[Desktop Entry]\nType=Application\nName=Report FDs\nExec=${script}\n`,
  );

  await Effect.gen(function* () {
    const launcher = yield* Launcher;
    yield* launcher.launchApp("hydatos-report-fds");
  }).pipe(
    Effect.provide(Launcher.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.runPromise,
  );

  await expect.poll(() => existsSync(report)).toBe(true);
  expect(readFileSync(report, "utf8").trim().split("\n")).toEqual([
    "/dev/null",
    "/dev/null",
    "/dev/null",
  ]);
});
