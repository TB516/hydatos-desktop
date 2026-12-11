import gtkx from "@gtkx/cli/vitest-plugin";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Keep UI tests that use the default runtime away from the user's real state files
// (`do-not-disturb.json`, `app-usage.json`).
const testStateHome = mkdtempSync(join(tmpdir(), "hydatos-shell-test-state-"));
process.on("exit", () => rmSync(testStateHome, { recursive: true, force: true }));

// `logic` runs logic tests on plain Node. `ui` runs component and shell tests, each worker
// inside its own headless sway and D-Bus from the GTKX plugin. See Testing in docs/development.md.
export default defineConfig({
  test: {
    // The clock formats in the local time zone and locale.
    env: { TZ: "UTC", LC_ALL: "en_US.UTF-8" },
    projects: [
      {
        extends: true,
        test: {
          name: "logic",
          include: ["src/**/*.test.ts"],
        },
      },
      {
        extends: true,
        plugins: [gtkx()],
        test: {
          name: "ui",
          // Lets leak tests collect garbage on demand (`tests/fixtures/gc.ts`).
          execArgv: ["--expose-gc"],
          include: ["src/**/*.test.tsx", "tests/**/*.test.ts"],
          // gtk4-layer-shell must load before libwayland-client, and GTKX loads libraries
          // on first use, after GTK. Workers and the shell they start need it preloaded.
          env: { LD_PRELOAD: "libgtk4-layer-shell.so.0", XDG_STATE_HOME: testStateHome },
        },
      },
    ],
  },
});
