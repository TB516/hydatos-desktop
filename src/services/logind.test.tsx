import { expect, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { fakeLogind } from "../../tests/fixtures/logind.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import { readLockedHint, setLockedHint, watchSleepInhibited } from "./logind.ts";

it.live("reports no sleep inhibitor without logind or a bus", () =>
  Effect.gen(function* () {
    const bus = yield* privateBus;
    const withoutLogind = yield* watchStates(watchSleepInhibited(Effect.succeed(bus)));
    const withoutBus = yield* watchStates(watchSleepInhibited(Effect.succeed(null)));

    expect(yield* withoutLogind(() => true)).toBe(false);
    expect(yield* withoutBus(() => true)).toBe(false);
  }),
);

it.live("follows sleep in logind's BlockInhibited, whether a change sends the value or not", () =>
  Effect.gen(function* () {
    const logind = yield* fakeLogind({ blockInhibited: "handle-lid-switch:sleep:idle" });
    const bus = yield* privateBus;
    const next = yield* watchStates(watchSleepInhibited(Effect.succeed(bus)));

    expect(yield* next(() => true)).toBe(true);

    // `sleepy` isn't `sleep`.
    yield* logind.change("idle:sleepy");
    expect(yield* next(() => true)).toBe(false);

    yield* logind.invalidate("sleep");
    expect(yield* next(() => true)).toBe(true);

    // Only changes come through, so the same value again sends nothing before the next one.
    yield* logind.change("shutdown:sleep");
    yield* logind.invalidate("");
    expect(yield* next(() => true)).toBe(false);
  }),
);

it.live("picks logind up when it starts and drops back to false when it stops", () =>
  Effect.gen(function* () {
    const bus = yield* privateBus;
    const next = yield* watchStates(watchSleepInhibited(Effect.succeed(bus)));

    expect(yield* next(() => true)).toBe(false);

    // A child of the test's scope, so logind still stops if the test fails before stopping it.
    const logindScope = yield* Scope.fork(yield* Scope.Scope);
    yield* fakeLogind({ blockInhibited: "sleep" }).pipe(Scope.provide(logindScope));
    expect(yield* next(() => true)).toBe(true);

    yield* Scope.close(logindScope, Exit.void);
    expect(yield* next(() => true)).toBe(false);
  }),
);

it.live("reads and sets the display session's LockedHint", () =>
  Effect.gen(function* () {
    const logind = yield* fakeLogind({ blockInhibited: "", lockedHint: true });
    const bus = Effect.succeed(yield* privateBus);

    expect(yield* readLockedHint(bus)).toBe(true);

    yield* setLockedHint(bus, false);
    expect(yield* logind.lockedHint).toBe(false);
    expect(yield* readLockedHint(bus)).toBe(false);
  }),
);

it.live("reads LockedHint as false without logind", () =>
  Effect.gen(function* () {
    const bus = yield* privateBus;

    expect(yield* readLockedHint(Effect.succeed(bus))).toBe(false);
  }),
);
