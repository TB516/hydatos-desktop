import * as GObject from "@gtkx/gi/gobject";
import * as UPowerGlib from "@gtkx/gi/upowerglib";
import { Cause, Context, Effect, Layer, Queue, Schedule, Stream } from "effect";

/**
 * Whether the machine runs on battery or AC power, from UPower. Without UPower, the machine
 * counts as being on AC, so the service never fails to start.
 */
export class PowerSource extends Context.Service<
  PowerSource,
  {
    /** True while running on battery, then the new value after every change. */
    readonly onBattery: Stream.Stream<boolean>;
  }
>()("hydatos-shell/PowerSource") {
  static readonly layer = Layer.effect(
    PowerSource,
    Effect.gen(function* () {
      // Connects on first use and only once. Waiting for UPower while the layer builds would
      // hold up the whole shared runtime, and with it every atom. A brief retry avoids a
      // startup race permanently sticking a laptop on AC power.
      const getClient = yield* Effect.cached(
        Effect.tryPromise(() => UPowerGlib.Client.newAsync()).pipe(
          Effect.timeout("5 seconds"),
          Effect.retry({ times: 2, schedule: Schedule.spaced("1 second") }),
          Effect.catch((error) =>
            Effect.logWarning("UPower is unavailable", Cause.fail(error)).pipe(Effect.as(null)),
          ),
        ),
      );

      return PowerSource.of({
        onBattery: Stream.unwrap(
          Effect.map(getClient, (client) => {
            if (client === null) {
              return Stream.succeed(false);
            }

            return Stream.callback<boolean>((queue) =>
              Effect.gen(function* () {
                Queue.offerUnsafe(queue, client.getOnBattery());

                const handlerId = client.connect("notify::on-battery", () => {
                  Queue.offerUnsafe(queue, client.getOnBattery());
                });
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => GObject.signalHandlerDisconnect(client, handlerId)),
                );
              }),
            ).pipe(Stream.changes);
          }),
        ),
      });
    }),
  );
}
