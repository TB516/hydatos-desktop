import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, Layer, Queue, Stream } from "effect";
import {
  callDBus,
  getSystemBus,
  propertiesChanged,
  subscribeDBusSignal,
  PROPERTIES_INTERFACE,
} from "./dbus/client.ts";

const SYSTEMD_BUS_NAME = "org.freedesktop.systemd1";
const SYSTEMD_PATH = "/org/freedesktop/systemd1";
const MANAGER_INTERFACE = "org.freedesktop.systemd1.Manager";
const UNIT_INTERFACE = "org.freedesktop.systemd1.Unit";

const BOOTC_FINALIZE = "bootc-finalize-staged.service";
const OSTREE_FINALIZE = "ostree-finalize-staged.service";
const BOOTC_FETCH = "bootc-fetch-apply-updates.service";

// systemd's object paths for the units, with every character but letters and digits escaped as
// `_XX`. Only these three units' signals tick, so other units' chatter costs nothing.
const unitPaths = {
  [BOOTC_FINALIZE]: "/org/freedesktop/systemd1/unit/bootc_2dfinalize_2dstaged_2eservice",
  [OSTREE_FINALIZE]: "/org/freedesktop/systemd1/unit/ostree_2dfinalize_2dstaged_2eservice",
  [BOOTC_FETCH]: "/org/freedesktop/systemd1/unit/bootc_2dfetch_2dapply_2dupdates_2eservice",
};

type WatchedUnit = keyof typeof unitPaths;

/**
 * A unit's `ActiveState`, or `inactive` when systemd hasn't loaded it (`NoSuchUnit`), isn't
 * running, or can't be reached.
 */
const readActiveState = (bus: Gio.DBusConnection, unit: WatchedUnit) =>
  callDBus(
    bus,
    {
      busName: SYSTEMD_BUS_NAME,
      objectPath: SYSTEMD_PATH,
      interfaceName: MANAGER_INTERFACE,
      method: "GetUnit",
      parameters: new GLib.Variant("(s)", [unit]),
      replyType: "(o)",
    },
    (reply) => reply.getChildValue(0).getString()[0],
  ).pipe(
    Effect.flatMap((unitPath) =>
      callDBus(
        bus,
        {
          busName: SYSTEMD_BUS_NAME,
          objectPath: unitPath,
          interfaceName: PROPERTIES_INTERFACE,
          method: "Get",
          parameters: new GLib.Variant("(ss)", [UNIT_INTERFACE, "ActiveState"]),
          replyType: "(v)",
        },
        (reply) => reply.getChildValue(0).getVariant().getString()[0],
      ),
    ),
    Effect.orElseSucceed(() => "inactive"),
  );

/**
 * Whether a staged update waits for the next boot. bootc starts its finalize unit before
 * `bootc-fetch-apply-updates` finishes pulling, so a fetch still running means not yet.
 */
const readReady = (bus: Gio.DBusConnection) =>
  Effect.all(
    {
      bootcFinalize: readActiveState(bus, BOOTC_FINALIZE),
      ostreeFinalize: readActiveState(bus, OSTREE_FINALIZE),
      fetch: readActiveState(bus, BOOTC_FETCH),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      ({ bootcFinalize, ostreeFinalize, fetch }) =>
        (bootcFinalize === "active" || ostreeFinalize === "active") &&
        fetch !== "activating" &&
        fetch !== "active",
    ),
  );

const makeSystemUpdate = Effect.fnUntraced(function* (
  connect: Effect.Effect<Gio.DBusConnection | null>,
) {
  // Connects on first use, so the shared runtime never waits on the system bus.
  const getBus = yield* Effect.cached(connect);

  return SystemUpdate.of({
    ready: Stream.unwrap(
      Effect.map(getBus, (bus) => {
        if (bus === null) {
          return Stream.succeed(false);
        }

        return watchUnits(bus).pipe(
          // Reads after the signal that ticked has finished, never inside it.
          Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readReady(bus)))),
          Stream.changes,
        );
      }),
    ),
  });
});

/**
 * Whether bootc or OSTree has staged an OS update that the next restart applies, from systemd on
 * the system bus. Without systemd or the bus it reports false, so the service never fails to
 * start.
 */
export class SystemUpdate extends Context.Service<
  SystemUpdate,
  {
    /** Whether an update is staged, then the new value after every change. */
    readonly ready: Stream.Stream<boolean>;
  }
>()("hydatos-desktop/services/system-update/SystemUpdate") {
  /** Talks to systemd on `bus`, which tests point at their private bus. */
  static layerOn(bus: Gio.DBusConnection) {
    return Layer.effect(SystemUpdate, makeSystemUpdate(Effect.succeed(bus)));
  }

  static readonly layer = Layer.effect(SystemUpdate, makeSystemUpdate(getSystemBus));
}

/**
 * Ticks now, and when one of the watched units changes, loads or unloads. Subscribes to systemd's
 * Manager for the stream's life, since systemd only sends unit signals while a client is
 * subscribed. A burst of signals reads the units once.
 */
function watchUnits(bus: Gio.DBusConnection): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        const callManager = (method: "Subscribe" | "Unsubscribe") =>
          callDBus(bus, {
            busName: SYSTEMD_BUS_NAME,
            objectPath: SYSTEMD_PATH,
            interfaceName: MANAGER_INTERFACE,
            method,
          });

        yield* Effect.acquireRelease(callManager("Subscribe").pipe(Effect.ignore), () =>
          callManager("Unsubscribe").pipe(Effect.ignore),
        );

        for (const [unit, path] of Object.entries(unitPaths)) {
          yield* subscribeDBusSignal(
            bus,
            propertiesChanged(SYSTEMD_BUS_NAME, path, UNIT_INTERFACE),
            tick,
          );

          for (const member of ["UnitNew", "UnitRemoved"]) {
            yield* subscribeDBusSignal(
              bus,
              {
                sender: SYSTEMD_BUS_NAME,
                interfaceName: MANAGER_INTERFACE,
                member,
                objectPath: SYSTEMD_PATH,
                arg0: unit,
              },
              tick,
            );
          }
        }

        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}
