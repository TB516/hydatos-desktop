import { expect, it } from "@effect/vitest";
import { Effect, Exit, Schedule, Scope } from "effect";
import { privateBus } from "../../tests/fixtures/dbus.ts";
import { fakeLogind } from "../../tests/fixtures/logind.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import { readLockedHint, setLockedHint, watchLockEvents, watchSleepInhibited } from "./logind.ts";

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

it.live(
  "holds a sleep delay lock until PrepareForSleep's release runs, and re-acquires it on wake",
  () =>
    Effect.gen(function* () {
      const logind = yield* fakeLogind({ blockInhibited: "" });
      const bus = yield* privateBus;
      const activeCount = yield* watchStates(logind.activeInhibitors);
      expect(yield* activeCount((count) => count === 0)).toBe(0);

      const watchScope = yield* Scope.fork(yield* Scope.Scope);
      const nextEvent = yield* watchStates(watchLockEvents(Effect.succeed(bus))).pipe(
        Scope.provide(watchScope),
      );

      expect(yield* activeCount((count) => count === 1)).toBe(1);
      expect(yield* logind.inhibitors).toEqual([
        {
          what: "sleep",
          who: "Hydatos Shell",
          why: "Lock the screen before suspending",
          mode: "delay",
        },
      ]);

      // Suspend holds the delay lock open until the caller finishes locking and releases it.
      yield* logind.prepareForSleep(true);
      const sleep = yield* nextEvent(
        (event) => typeof event === "object" && event.kind === "sleep",
      );
      expect(typeof sleep).toBe("object");

      if (typeof sleep === "object") {
        yield* sleep.release;
      }

      // Drop the stand-in daemon's JS wrapper around the sent `Gio.UnixFDList` so its copy closes.
      const waitForNoInhibitors = Effect.gen(function* () {
        const { gc } = globalThis;
        expect(gc).toBeDefined();
        yield* Effect.sync(() => gc?.()).pipe(
          Effect.repeat(Schedule.spaced("20 millis")),
          Effect.forkScoped,
        );
        expect(yield* activeCount((count) => count === 0)).toBe(0);
      }).pipe(Effect.scoped);

      yield* waitForNoInhibitors;

      // Waking re-acquires a fresh delay lock for the next suspend.
      yield* logind.prepareForSleep(false);
      expect(yield* activeCount((count) => count === 1)).toBe(1);

      // Turning the watcher off releases the delay lock straight away.
      yield* Scope.close(watchScope, Exit.void);
      yield* waitForNoInhibitors;
    }),
);
