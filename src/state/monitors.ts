import { Stream } from "effect";
import { Monitors } from "../services/monitors.ts";
import { shellRuntime } from "./runtime.ts";

/** The monitors currently attached, updated as they are plugged in and unplugged. */
export const monitors = shellRuntime.atom(
  Stream.unwrap(Monitors.useSync((service) => service.changes)),
);
