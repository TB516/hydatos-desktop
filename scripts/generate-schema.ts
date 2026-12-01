// Writes settings.schema.json, the JSON Schema editors check settings.jsonc with, from the
// settings' Effect Schema, into `dist/` by default or the folder given as the first argument.
// See "Settings" in docs/development.md.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { settingsJsonSchema } from "../src/services/settings/schema.ts";

const projectRoot = join(import.meta.dirname, "..");
const outDir = resolve(projectRoot, process.argv[2] ?? "dist");

mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(outDir, "settings.schema.json"),
  `${JSON.stringify(settingsJsonSchema(), null, 2)}\n`,
);
