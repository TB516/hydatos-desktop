// The real settings service for component tests, with the built-in defaults.

import { NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "../../src/services/settings/settings.ts";

/**
 * `Settings` reading a user file in a folder that's never made and no OS file, so it has the
 * built-in defaults, never the session's own `~/.config/hydatos-shell/settings.jsonc`.
 */
export const defaultSettingsLayer = Settings.layerAt({
  userPath: join(tmpdir(), `hydatos-shell-no-settings-${process.pid}`, "settings.jsonc"),
  systemPaths: [],
}).pipe(Layer.provide(NodeServices.layer));
