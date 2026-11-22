import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Context, DateTime, Effect, Layer, Option, Queue, Stream } from "effect";

const TIMEDATE_BUS_NAME = "org.freedesktop.timedate1";
const TIMEDATE_OBJECT_PATH = "/org/freedesktop/timedate1";
const TIMEDATE_INTERFACE = "org.freedesktop.timedate1";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";

/** The system's time zone, updated live when timedated changes it. */
export class TimeZone extends Context.Service<
  TimeZone,
  {
    /** The current time zone, then a new one after every system time zone change. */
    readonly changes: Stream.Stream<DateTime.TimeZone>;
  }
>()("hydatos-shell/TimeZone") {
  static readonly layer = Layer.succeed(
    TimeZone,
    TimeZone.of({
      changes: watchSystemTimeZone().pipe(
        Stream.changesWith((a, b) => DateTime.zoneToString(a) === DateTime.zoneToString(b)),
      ),
    }),
  );
}

function watchSystemTimeZone(): Stream.Stream<DateTime.TimeZone> {
  return Stream.callback<DateTime.TimeZone>((queue) =>
    Effect.gen(function* () {
      Queue.offerUnsafe(queue, DateTime.zoneMakeLocal());

      // Respect an explicit TZ override (including TZ=UTC in tests) instead of overriding it.
      if (process.env.TZ !== undefined && process.env.TZ.length > 0) {
        return;
      }

      const bus = yield* Effect.try(() => Gio.busGetSync(Gio.BusType.SYSTEM, null)).pipe(
        Effect.orElseSucceed(() => null),
      );

      if (bus === null) {
        return;
      }

      const offerZoneName = (zoneName: string) => {
        const zone = DateTime.zoneMakeNamed(zoneName);

        if (Option.isSome(zone)) {
          Queue.offerUnsafe(queue, zone.value);
        }
      };

      const subscriptionId = bus.signalSubscribe(
        TIMEDATE_BUS_NAME,
        PROPERTIES_INTERFACE,
        "PropertiesChanged",
        TIMEDATE_OBJECT_PATH,
        TIMEDATE_INTERFACE,
        Gio.DBusSignalFlags.NONE,
        (_connection, _sender, _path, _iface, _signal, parameters) => {
          const changed = parameters.getChildValue(1);
          const value = new GLib.VariantDict(changed).lookupValue(
            "Timezone",
            new GLib.VariantType("s"),
          );

          if (value !== null) {
            const [zoneName] = value.getString();
            offerZoneName(zoneName);
          }
        },
      );

      yield* Effect.addFinalizer(() => Effect.sync(() => bus.signalUnsubscribe(subscriptionId)));

      yield* readCurrentTimeZone(bus).pipe(
        Effect.tap((zoneName) => {
          if (zoneName === null) {
            return Effect.void;
          }

          return Effect.sync(() => offerZoneName(zoneName));
        }),
        Effect.forkScoped,
      );
    }),
  );
}

function readCurrentTimeZone(bus: Gio.DBusConnection): Effect.Effect<string | null> {
  return Effect.tryPromise(async () => {
    const reply = await bus.call(
      TIMEDATE_BUS_NAME,
      TIMEDATE_OBJECT_PATH,
      PROPERTIES_INTERFACE,
      "Get",
      GLib.Variant.newTuple([
        GLib.Variant.newString(TIMEDATE_INTERFACE),
        GLib.Variant.newString("Timezone"),
      ]),
      new GLib.VariantType("(v)"),
      Gio.DBusCallFlags.NONE,
      5_000,
    );
    const [zoneName] = reply.getChildValue(0).getVariant().getString();

    if (zoneName.length === 0) {
      return null;
    }

    return zoneName;
  }).pipe(Effect.orElseSucceed(() => null));
}
