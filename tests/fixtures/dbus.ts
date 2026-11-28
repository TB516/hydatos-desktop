// Test fixtures for services that talk D-Bus: connections to the test worker's private bus from
// `@gtkx/cli/vitest-plugin`, where stand-in daemons own the names the real ones would.

import * as Gio from "@gtkx/gi/gio";
import { Deferred, Effect } from "effect";

/**
 * A new connection to the test worker's private D-Bus, closed with the scope. Each service
 * under test and each stand-in daemon gets its own, like separate processes would.
 */
export const privateBus = Effect.acquireRelease(
  Effect.promise(() =>
    Gio.DBusConnection.newForAddress(
      Gio.dbusAddressGetForBusSync(Gio.BusType.SESSION, null),
      Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
        Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
      null,
    ),
  ),
  (bus) => Effect.promise(() => bus.close()),
);

/**
 * Owns `name` on `bus` for the scope, like the daemon a test stands in for, and waits until the
 * bus has given it. A daemon from an earlier test may still hold the name for a moment.
 */
export const ownBusName = Effect.fn("ownBusName")(function* (
  bus: Gio.DBusConnection,
  name: string,
) {
  const acquired = yield* Deferred.make<void>();

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Gio.busOwnNameOnConnection(
        bus,
        name,
        Gio.BusNameOwnerFlags.NONE,
        () => Deferred.doneUnsafe(acquired, Effect.void),
        null,
      ),
    ),
    (ownerId) => Effect.sync(() => Gio.busUnownName(ownerId)),
  );

  yield* Deferred.await(acquired).pipe(Effect.timeout("5 seconds"));
});
