import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Scope } from "effect";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import type { NextState } from "../../tests/fixtures/streams.ts";
import { fakeSystemd } from "../../tests/fixtures/systemd.ts";
import { SystemUpdate } from "./system-update.ts";

/**
 * Runs `use` with a way to wait for the next value of a SystemUpdate service on its own
 * connection to the worker's private bus.
 */
function withSystemUpdate<A, E>(
  use: (nextReady: NextState<boolean>) => Effect.Effect<A, E, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const bus = yield* privateBus;

    return yield* Effect.gen(function* () {
      const systemUpdate = yield* SystemUpdate;
      return yield* use(yield* watchStates(systemUpdate.ready));
    }).pipe(Effect.provide(SystemUpdate.layerOn(bus)));
  });
}

it.live("reports no update without systemd", () =>
  withSystemUpdate((nextReady) =>
    Effect.gen(function* () {
      expect(yield* nextReady(() => true)).toBe(false);
    }),
  ),
);

it.live("reports an update once it's staged and bootc has finished fetching", () =>
  Effect.gen(function* () {
    // bootc starts its finalize unit while the fetch is still pulling.
    const systemd = yield* fakeSystemd({
      "bootc-finalize-staged.service": "active",
      "bootc-fetch-apply-updates.service": "activating",
    });

    yield* withSystemUpdate((nextReady) =>
      Effect.gen(function* () {
        // Each step flips the value, since only changes come through.
        expect(yield* nextReady(() => true)).toBe(false);

        yield* systemd.setUnit("bootc-fetch-apply-updates.service", "inactive");
        expect(yield* nextReady(() => true)).toBe(true);

        yield* systemd.setUnit("bootc-fetch-apply-updates.service", "active");
        expect(yield* nextReady(() => true)).toBe(false);

        yield* systemd.setUnit("bootc-fetch-apply-updates.service", null);
        expect(yield* nextReady(() => true)).toBe(true);

        yield* systemd.setUnit("bootc-finalize-staged.service", "inactive");
        expect(yield* nextReady(() => true)).toBe(false);

        yield* systemd.setUnit("ostree-finalize-staged.service", "active");
        expect(yield* nextReady(() => true)).toBe(true);

        yield* systemd.setUnit("ostree-finalize-staged.service", null);
        expect(yield* nextReady(() => true)).toBe(false);
      }),
    );
  }),
);
