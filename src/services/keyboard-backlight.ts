import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { callDBus, getSystemBus, nameOwnerChanged, subscribeDBusSignal } from "./dbus.ts";

const UPOWER_BUS_NAME = "org.freedesktop.UPower";
const KBD_BACKLIGHT_PATH = "/org/freedesktop/UPower/KbdBacklight";
const KBD_BACKLIGHT_INTERFACE = "org.freedesktop.UPower.KbdBacklight";

const kbdBacklight = {
  busName: UPOWER_BUS_NAME,
  objectPath: KBD_BACKLIGHT_PATH,
  interfaceName: KBD_BACKLIGHT_INTERFACE,
};

/** The keyboard backlight, from UPower. */
export type KeyboardBacklightState = {
  /** False without a keyboard backlight, or without UPower, so its control hides. */
  readonly available: boolean;
  /** The brightness, from 0 (off) to 1 (brightest). */
  readonly level: number;
  /** How many brightness steps the keyboard has above off, or 0 without one. */
  readonly steps: number;
};

/** UPower refused to change the keyboard backlight, or there's none. */
export class KeyboardBacklightCallFailed extends Schema.TaggedError<
  KeyboardBacklightCallFailed,
  { readonly brand: unique symbol }
>()("KeyboardBacklightCallFailed", {
  message: Schema.String,
}) {}

const unavailableState: KeyboardBacklightState = { available: false, level: 0, steps: 0 };

const makeKeyboardBacklight = Effect.fnUntraced(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
) {
  // Connects on first use, so the shared runtime never waits on the system bus.
  const getBus = yield* Effect.cached(connect);

  /** Calls one of the backlight's methods that return a brightness, like `GetBrightness`. */
  const readBrightness = (bus: Gio.DBusConnection, method: "GetBrightness" | "GetMaxBrightness") =>
    callDBus(bus, { ...kbdBacklight, method, replyType: "(i)" }).pipe(
      Effect.map((reply) => reply.getChildValue(0).getInt32()),
    );

  // UPower only has the object on machines with a keyboard backlight.
  const readState = (bus: Gio.DBusConnection) =>
    Effect.gen(function* () {
      // UPower's brightest step differs between keyboards.
      const maxBrightness = yield* readBrightness(bus, "GetMaxBrightness");
      const brightness = yield* readBrightness(bus, "GetBrightness");

      if (maxBrightness <= 0) {
        return unavailableState;
      }

      return { available: true, level: brightness / maxBrightness, steps: maxBrightness };
    }).pipe(
      Effect.catch((error) =>
        Effect.logDebug("The keyboard backlight is unavailable", Cause.fail(error)).pipe(
          Effect.as(unavailableState),
        ),
      ),
      // A GTKX binding that throws is a defect, which would otherwise end the stream.
      Effect.catchDefect((defect) =>
        Effect.logWarning("The keyboard backlight is unavailable", Cause.die(defect)).pipe(
          Effect.as(unavailableState),
        ),
      ),
    );

  return KeyboardBacklight.of({
    changes: Stream.unwrap(
      Effect.map(getBus, (bus) => {
        if (bus === null) {
          return Stream.succeed(unavailableState);
        }

        return watchBacklight(bus).pipe(
          // Reads after the signal that ticked has finished, never inside it.
          Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readState(bus)))),
          Stream.changes,
        );
      }),
    ),

    setLevel: Effect.fn("KeyboardBacklight.setLevel")(function* (level: number) {
      const bus = yield* getBus;

      if (bus === null) {
        return yield* new KeyboardBacklightCallFailed({
          message: "No system bus to reach UPower through",
        });
      }

      if (!Number.isFinite(level)) {
        return yield* new KeyboardBacklightCallFailed({ message: `${level} isn't a level` });
      }

      yield* Effect.gen(function* () {
        const maxBrightness = yield* readBrightness(bus, "GetMaxBrightness");
        const brightness = Math.round(Math.min(1, Math.max(0, level)) * maxBrightness);

        yield* callDBus(bus, {
          ...kbdBacklight,
          method: "SetBrightness",
          parameters: new GLib.Variant("(i)", [brightness]),
        });
      }).pipe(
        Effect.mapError((error) => new KeyboardBacklightCallFailed({ message: error.message })),
      );
    }),
  });
});

/**
 * The keyboard backlight from UPower on the system bus. Without one, or without UPower, the
 * state reports `available: false`, so the service never fails to start, and it picks UPower
 * up when it starts later.
 */
export class KeyboardBacklight extends Context.Service<
  KeyboardBacklight,
  {
    /** The current keyboard backlight state, then the new state after every change. */
    readonly changes: Stream.Stream<KeyboardBacklightState>;
    /** Sets the brightness from 0 (off) to 1 (brightest), rounded to the keyboard's steps. */
    readonly setLevel: (level: number) => Effect.Effect<void, KeyboardBacklightCallFailed>;
  }
>()("hydatos-shell/KeyboardBacklight") {
  /** Talks to the UPower on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(KeyboardBacklight, makeKeyboardBacklight(Effect.succeed(bus)));
  }

  static readonly layer = Layer.effect(KeyboardBacklight, makeKeyboardBacklight(getSystemBus));
}

/**
 * Ticks now, after every brightness change, from the keyboard's own keys or any app, and when
 * UPower starts or stops. A burst of signals reads the state once.
 */
function watchBacklight(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        // Both `BrightnessChanged` and the newer `BrightnessChangedWithSource`.
        yield* subscribeDBusSignal(
          bus,
          {
            sender: UPOWER_BUS_NAME,
            interfaceName: KBD_BACKLIGHT_INTERFACE,
            member: null,
            objectPath: KBD_BACKLIGHT_PATH,
          },
          tick,
        );
        yield* subscribeDBusSignal(bus, nameOwnerChanged(UPOWER_BUS_NAME), tick);

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}
