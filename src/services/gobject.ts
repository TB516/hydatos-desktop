import * as GObject from "@gtkx/gi/gobject";
import { Effect } from "effect";

/** Keeps the signal handler that `connect` returns connected until the scope closes. */
export function connectScoped(instance: GObject.Object, connect: () => bigint) {
  return Effect.acquireRelease(Effect.sync(connect), (handlerId) =>
    Effect.sync(() => GObject.signalHandlerDisconnect(instance, handlerId)),
  );
}
