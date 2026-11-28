import { Effect, Exit, Scope } from "effect";
import { expect, test } from "vitest";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { fakePowerProfiles } from "../../tests/fixtures/power-profiles.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import { PowerProfiles, type PowerProfilesState } from "./power-profiles.ts";

/**
 * Runs `use` against a PowerProfiles service on its own connection to the worker's private bus,
 * with a way to wait for its next state that matches a predicate. `signal` is the test's, so a
 * test that times out still closes its connections and gives up its bus names.
 */
function withPowerProfiles<A, E>(
  signal: AbortSignal,
  use: (
    powerProfiles: PowerProfiles["Service"],
    nextState: (
      predicate: (state: PowerProfilesState) => boolean,
    ) => Effect.Effect<PowerProfilesState, unknown>,
  ) => Effect.Effect<A, E, Scope.Scope>,
) {
  const program = Effect.gen(function* () {
    const bus = yield* privateBus;

    return yield* Effect.gen(function* () {
      const powerProfiles = yield* PowerProfiles;
      const nextState = yield* watchStates(powerProfiles.changes);
      return yield* use(powerProfiles, nextState);
    }).pipe(Effect.provide(PowerProfiles.layerOn(bus)));
  });

  return Effect.runPromise(program.pipe(Effect.scoped), { signal });
}

test("reports the daemon's profiles and switches between them", async ({ signal }) => {
  const result = await withPowerProfiles(signal, (powerProfiles, nextState) =>
    Effect.gen(function* () {
      yield* fakePowerProfiles({
        activeProfile: "balanced",
        profiles: ["power-saver", "balanced", "performance"],
        performanceDegraded: "lap-detected",
      });
      const started = yield* nextState((state) => state.available);

      yield* powerProfiles.setProfile("power-saver");
      const switched = yield* nextState((state) => state.activeProfile === "power-saver");

      return { started, switched };
    }),
  );

  expect(result.started).toEqual({
    available: true,
    activeProfile: "balanced",
    profiles: ["power-saver", "balanced", "performance"],
    performanceDegraded: "lap-detected",
  });
  expect(result.switched.activeProfile).toBe("power-saver");
});

test("reports unavailable without the daemon, picks it up when it starts, and drops it when it stops", async ({
  signal,
}) => {
  const result = await withPowerProfiles(signal, (powerProfiles, nextState) =>
    Effect.gen(function* () {
      const before = yield* nextState(() => true);
      const setProfile = yield* powerProfiles.setProfile("performance").pipe(Effect.flip);

      // A child of the test's scope, so the daemon still stops if the test fails before stopping it.
      const daemonScope = yield* Scope.fork(yield* Scope.Scope);
      yield* fakePowerProfiles({
        activeProfile: "power-saver",
        profiles: ["power-saver", "balanced"],
        performanceDegraded: "",
      }).pipe(Scope.provide(daemonScope));
      const started = yield* nextState(() => true);

      yield* Scope.close(daemonScope, Exit.void);
      const stopped = yield* nextState(() => true);

      return { before, setProfile: setProfile._tag, started, stopped };
    }),
  );

  const unavailable = {
    available: false,
    activeProfile: null,
    profiles: [],
    performanceDegraded: null,
  };

  expect(result.before).toEqual(unavailable);
  expect(result.setProfile).toBe("PowerProfilesCallFailed");
  expect(result.started).toEqual({
    available: true,
    activeProfile: "power-saver",
    profiles: ["power-saver", "balanced"],
    performanceDegraded: null,
  });
  expect(result.stopped).toEqual(unavailable);
});
