import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import {
  callDBus,
  getSystemBus,
  nameOwnerChanged,
  propertiesChanged,
  setDBusProperty,
  subscribeDBusSignal,
} from "./dbus.ts";

const POWER_PROFILES_BUS_NAME = "org.freedesktop.UPower.PowerProfiles";
const POWER_PROFILES_PATH = "/org/freedesktop/UPower/PowerProfiles";
const POWER_PROFILES_INTERFACE = "org.freedesktop.UPower.PowerProfiles";

const PowerProfile = Schema.Literals(["power-saver", "balanced", "performance"]);

/** One of power-profiles-daemon's profiles. */
export type PowerProfile = typeof PowerProfile.Type;

/** Everything the shell shows about power profiles, from power-profiles-daemon. */
export type PowerProfilesState = {
  /** False without power-profiles-daemon, so the power mode toggle hides. */
  readonly available: boolean;
  /** The profile in use, or null while unavailable. */
  readonly activeProfile: PowerProfile | null;
  /** The profiles this machine supports, in the daemon's order. */
  readonly profiles: ReadonlyArray<PowerProfile>;
  /**
   * Why the performance profile is running slower, such as `lap-detected` or
   * `high-operating-temperature`, or null when it isn't.
   */
  readonly performanceDegraded: string | null;
};

/** power-profiles-daemon refused to change the profile, or isn't running. */
export class PowerProfilesCallFailed extends Schema.TaggedError<
  PowerProfilesCallFailed,
  { readonly brand: unique symbol }
>()("PowerProfilesCallFailed", {
  message: Schema.String,
}) {}

const unavailableState: PowerProfilesState = {
  available: false,
  activeProfile: null,
  profiles: [],
  performanceDegraded: null,
};

const DaemonProperties = Schema.Struct({
  ActiveProfile: PowerProfile,
  Profiles: Schema.Array(Schema.Struct({ Profile: Schema.String })),
  PerformanceDegraded: Schema.optional(Schema.String),
});
const decodeDaemonProperties = Schema.decodeUnknownOption(DaemonProperties);
const isPowerProfile = Schema.is(PowerProfile);

const makePowerProfiles = Effect.fnUntraced(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
) {
  // Connects on first use, so the shared runtime never waits on the system bus.
  const getBus = yield* Effect.cached(connect);

  const readState = (bus: Gio.DBusConnection) =>
    callDBus(bus, {
      busName: POWER_PROFILES_BUS_NAME,
      objectPath: POWER_PROFILES_PATH,
      interfaceName: "org.freedesktop.DBus.Properties",
      method: "GetAll",
      parameters: new GLib.Variant("(s)", [POWER_PROFILES_INTERFACE]),
      replyType: "(a{sv})",
    }).pipe(
      Effect.map((reply) => powerProfilesState(reply.getChildValue(0).recursiveUnpack())),
      Effect.catch((error) =>
        Effect.logWarning("power-profiles-daemon is unavailable", Cause.fail(error)).pipe(
          Effect.as(unavailableState),
        ),
      ),
      // A GTKX binding that throws is a defect, which would otherwise end the stream.
      Effect.catchDefect((defect) =>
        Effect.logWarning("power-profiles-daemon is unavailable", Cause.die(defect)).pipe(
          Effect.as(unavailableState),
        ),
      ),
    );

  return PowerProfiles.of({
    changes: Stream.unwrap(
      Effect.map(getBus, (bus) => {
        if (bus === null) {
          return Stream.succeed(unavailableState);
        }

        return watchDaemon(bus).pipe(
          // Reads after the signal that ticked has finished, never inside it.
          Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readState(bus)))),
          Stream.changes,
        );
      }),
    ),

    setProfile: Effect.fn("PowerProfiles.setProfile")(function* (profile: PowerProfile) {
      const bus = yield* getBus;

      if (bus === null) {
        return yield* new PowerProfilesCallFailed({
          message: "No system bus to reach power-profiles-daemon through",
        });
      }

      yield* setDBusProperty(
        bus,
        {
          busName: POWER_PROFILES_BUS_NAME,
          objectPath: POWER_PROFILES_PATH,
          interfaceName: POWER_PROFILES_INTERFACE,
        },
        "ActiveProfile",
        new GLib.Variant("s", profile),
      ).pipe(Effect.mapError((error) => new PowerProfilesCallFailed({ message: error.message })));
    }),
  });
});

/**
 * The power profile (power saver, balanced or performance) from power-profiles-daemon on the
 * system bus. Without the daemon the state reports `available: false`, so the service never
 * fails to start, and it picks the daemon up when it starts later.
 */
export class PowerProfiles extends Context.Service<
  PowerProfiles,
  {
    /** The current power profile state, then the new state after every change. */
    readonly changes: Stream.Stream<PowerProfilesState>;
    /** Switches to `profile`. */
    readonly setProfile: (profile: PowerProfile) => Effect.Effect<void, PowerProfilesCallFailed>;
  }
>()("hydatos-shell/PowerProfiles") {
  /** Talks to the power-profiles-daemon on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(PowerProfiles, makePowerProfiles(Effect.succeed(bus)));
  }

  static readonly layer = Layer.effect(PowerProfiles, makePowerProfiles(getSystemBus));
}

/**
 * Ticks now, after every property change, and when the daemon starts or stops. A burst of
 * signals reads the state once.
 */
function watchDaemon(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* subscribeDBusSignal(
          bus,
          propertiesChanged(POWER_PROFILES_BUS_NAME, POWER_PROFILES_PATH),
          tick,
        );
        yield* subscribeDBusSignal(bus, nameOwnerChanged(POWER_PROFILES_BUS_NAME), tick);

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}

/**
 * The power profile state from the daemon's unpacked properties. Profiles the shell doesn't
 * know are left out, and an unknown active profile reads as unavailable.
 */
export function powerProfilesState(properties: unknown): PowerProfilesState {
  const decoded = decodeDaemonProperties(properties);

  if (Option.isNone(decoded)) {
    return unavailableState;
  }

  const { ActiveProfile, Profiles, PerformanceDegraded } = decoded.value;

  return {
    available: true,
    activeProfile: ActiveProfile,
    profiles: Profiles.map((profile) => profile.Profile).filter(isPowerProfile),
    performanceDegraded:
      PerformanceDegraded === undefined || PerformanceDegraded === "" ? null : PerformanceDegraded,
  };
}
