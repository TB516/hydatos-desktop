import { Stream } from "effect";
import { SystemUpdate } from "../services/system-update.ts";
import { shellRuntime } from "./runtime.ts";

/** Whether a staged OS update waits for a restart, updated as it changes. */
export const systemUpdateReady = shellRuntime.atom(
  Stream.unwrap(SystemUpdate.useSync((systemUpdate) => systemUpdate.ready)),
);
