// Test fixtures for services that talk D-Bus: connections to the test worker's private bus from
// `@gtkx/cli/vitest-plugin`, where stand-in daemons own the names the real ones would, and a
// bus of a test's own for names the worker's bus already has taken.

import * as Gio from "@gtkx/gi/gio";
import { Deferred, Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** A new connection to the bus at `address`, closed with the scope. */
function connectTo(address: string) {
  return Effect.acquireRelease(
    Effect.promise(() =>
      Gio.DBusConnection.newForAddress(
        address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
          Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        null,
      ),
    ),
    (bus) => Effect.promise(() => bus.close()),
  );
}

/**
 * A new connection to the test worker's private D-Bus, closed with the scope. Each service
 * under test and each stand-in daemon gets its own, like separate processes would.
 */
export const privateBus = Effect.suspend(() =>
  connectTo(Gio.dbusAddressGetForBusSync(Gio.BusType.SESSION, null)),
);

/**
 * Starts a `dbus-daemon` of the test's own for the scope, in a temporary folder under `/tmp`
 * (socket paths stop at 108 bytes), and returns a way to open connections to it. The worker's
 * bus already has `org.freedesktop.Notifications`, taken by the plugin's built-in stand-in, and
 * this one has nothing on it, not even services to start on demand.
 */
export const ownBus = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const runtimeDir = yield* fs.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "hydatos-bus-",
  });
  const socket = path.join(runtimeDir, "bus");
  const config = path.join(runtimeDir, "bus.conf");

  yield* fs.writeFileString(
    config,
    `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:path=${socket}</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`,
  );

  // `--print-address=1` prints the socket address only after `dbus-daemon` is listening.
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      "dbus-daemon",
      [`--config-file=${config}`, "--nofork", "--nopidfile", "--print-address=1"],
      {
        stdout: "pipe",
        stderr: "ignore",
      },
    ),
  );
  const addressLine = yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runHead,
    Effect.timeout("5 seconds"),
  );
  const address = addressLine._tag === "Some" ? addressLine.value.trim() : `unix:path=${socket}`;

  return {
    /** A new connection to the bus, closed with the scope that opens it. */
    connect: connectTo(address),
  };
});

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
