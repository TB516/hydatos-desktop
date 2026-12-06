import { expect, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { fakePowerProfiles } from "../../tests/fixtures/power-profiles.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import type { NextState } from "../../tests/fixtures/streams.ts";
import { PowerProfiles } from "./power-profiles.ts";
import type { PowerProfilesState } from "./power-profiles.ts";

/**
 * Runs `use` against a PowerProfiles service on its own connection to the worker's private bus,
 * with a way to wait for its next state that matches a predicate. The connections close and
 * give up their bus names with the test's scope, even when it times out.
 */
function withPowerProfiles<A, E>(
  use: (
    powerProfiles: PowerProfiles["Service"],
    nextState: NextState<PowerProfilesState>,
  ) => Effect.Effect<A, E, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const bus = yield* privateBus;

    return yield* Effect.gen(function* () {
      const powerProfiles = yield* PowerProfiles;
      const nextState = yield* watchStates(powerProfiles.changes);
      return yield* use(powerProfiles, nextState);
    }).pipe(Effect.provide(PowerProfiles.layerOn(bus)));
  });
}

it.live("reports the daemon's profiles and switches between them", () =>
  withPowerProfiles((powerProfiles, nextState) =>
    Effect.gen(function* () {
      yield* fakePowerProfiles({
        activeProfile: "balanced",
        profiles: ["power-saver", "balanced", "performance"],
        performanceDegraded: "lap-detected",
      });
      const started = yield* nextState((state) => state.available);

      yield* powerProfiles.setProfile("power-saver");
      const switched = yield* nextState((state) => state.activeProfile === "power-saver");

      expect(started).toEqual({
        available: true,
        activeProfile: "balanced",
        profiles: ["power-saver", "balanced", "performance"],
        performanceDegraded: "lap-detected",
      });
      expect(switched.activeProfile).toBe("power-saver");
    }),
  ),
);

it.live(
  "reports unavailable without the daemon, picks it up when it starts, and drops it when it stops",
  () =>
    withPowerProfiles((powerProfiles, nextState) =>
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

        const unavailable = {
          available: false,
          activeProfile: null,
          profiles: [],
          performanceDegraded: null,
        };

        expect(before).toEqual(unavailable);
        expect(setProfile._tag).toBe("PowerProfilesCallFailed");
        expect(started).toEqual({
          available: true,
          activeProfile: "power-saver",
          profiles: ["power-saver", "balanced"],
          performanceDegraded: null,
        });
        expect(stopped).toEqual(unavailable);
      }),
    ),
);
