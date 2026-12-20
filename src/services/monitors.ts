import * as Gdk from "@gtkx/gi/gdk";
import type * as Gio from "@gtkx/gi/gio";
import { Context, Effect, Layer, Queue, Stream } from "effect";
import { connectScoped } from "./gobject.ts";

/** The monitors GDK knows about, updated as they are plugged in and unplugged. */
export class Monitors extends Context.Service<
  Monitors,
  {
    /** The current monitor list, then a new list after every change. */
    readonly changes: Stream.Stream<ReadonlyArray<Gdk.Monitor>>;
  }
>()("hydatos-desktop/services/monitors") {
  static readonly layer = Layer.succeed(
    Monitors,
    Monitors.of({
      changes: Stream.callback<ReadonlyArray<Gdk.Monitor>>((queue) =>
        Effect.gen(function* () {
          const display = Gdk.Display.getDefault();

          if (display === null) {
            Queue.offerUnsafe(queue, []);
            return;
          }

          const model = display.getMonitors();
          Queue.offerUnsafe(queue, listMonitors(model));

          yield* connectScoped(model, () =>
            model.connect("items-changed", () => {
              Queue.offerUnsafe(queue, listMonitors(model));
            }),
          );
        }),
      ),
    }),
  );
}

function listMonitors(model: Gio.ListModel): ReadonlyArray<Gdk.Monitor> {
  const monitors: Array<Gdk.Monitor> = [];

  for (let position = 0; position < model.getNItems(); position++) {
    const item = model.getItem(position);

    if (item instanceof Gdk.Monitor) {
      monitors.push(item);
    }
  }

  return monitors;
}
