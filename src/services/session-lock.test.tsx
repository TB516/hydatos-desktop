// Locks the test worker's headless sway for real through ext-session-lock-v1, with bare lock
// surfaces, and always unlocks again before the next test.

import { assert, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { waitForCollected } from "../../tests/fixtures/gc.ts";
import { failOnGtkCriticals } from "../../tests/fixtures/gtk-criticals.ts";
import { addMonitor, swaymsg } from "../../tests/fixtures/sway.ts";
import { watchStates } from "../../tests/fixtures/streams.ts";
import type { NextState } from "../../tests/fixtures/streams.ts";
import { Logind } from "./logind.ts";
import { SessionLock } from "./session-lock.ts";
import type { SessionLockState } from "./session-lock.ts";

failOnGtkCriticals();

/** A stand-in logind, since logind can't run privately, that sets `LockedHint` as given. */
const standInLogind = (setLockedHint: Logind["Service"]["setLockedHint"]) =>
  Layer.succeed(
    Logind,
    Logind.of({
      session: Effect.succeed(null),
      lockEvents: Stream.empty,
      lockedHint: Effect.succeed(false),
      setLockedHint,
      sleepInhibited: Stream.make(false),
      setBrightness: () => Effect.void,
      suspend: Effect.void,
      reboot: Effect.void,
      powerOff: Effect.void,
      logout: Effect.void,
    }),
  );

/** A session lock of its own, recording each `LockedHint` it gives logind. */
const lockedSession = Effect.gen(function* () {
  const hints: Array<boolean> = [];
  const logind = standInLogind((locked) => Effect.sync(() => hints.push(locked)));
  const sessionLock = Context.get(
    yield* Layer.build(SessionLock.layer.pipe(Layer.provide(logind))),
    SessionLock,
  );
  const next = yield* watchStates(sessionLock.changes);
  // Added after the layer, so it unlocks before the layer lets go of the lock.
  yield* Effect.addFinalizer(() => sessionLock.unlock);

  expect((yield* next(() => true)).phase).toBe("unlocked");

  return { sessionLock, next, hints };
});

/** Waits for the lock to settle, either locked with its surfaces or unlocked again. */
const isSettled = (state: SessionLockState) =>
  state.phase === "unlocked" || (state.phase === "locked" && state.monitors.length > 0);

const isLocked = (state: SessionLockState) => state.phase === "locked";

const isUnlocked = (state: SessionLockState) => state.phase === "unlocked";

/** Locks and unlocks once more, which only works if the compositor's last lock really went. */
const locksAgain = Effect.fn("locksAgain")(function* (
  sessionLock: SessionLock["Service"],
  next: NextState<SessionLockState>,
) {
  yield* sessionLock.lock("shortcut or CLI");
  expect((yield* next(isSettled)).phase).toBe("locked");

  yield* sessionLock.unlock;
  expect((yield* next(isUnlocked)).phase).toBe("unlocked");
});

it.live("ignores a second lock while already locked or locking", () =>
  Effect.gen(function* () {
    const { sessionLock, next, hints } = yield* lockedSession;

    yield* sessionLock.lock("shortcut or CLI");
    yield* sessionLock.lock("shortcut or CLI");

    const locked = yield* next(isSettled);
    expect(locked.phase).toBe("locked");
    expect(locked.monitors).toHaveLength(1);
    expect(hints).toEqual([true]);

    yield* sessionLock.lock("shortcut or CLI");
    yield* sessionLock.unlock;
    expect((yield* next(isUnlocked)).phase).toBe("unlocked");
    expect(hints).toEqual([true, false]);
    yield* locksAgain(sessionLock, next);
  }),
);

it.live("unlocks once the compositor confirms a lock unlocked before then", () =>
  Effect.gen(function* () {
    const { sessionLock, next } = yield* lockedSession;

    // Back to back, as when logind's Unlock follows its Lock straight away.
    yield* sessionLock.lock("shortcut or CLI");
    yield* sessionLock.unlock;

    expect((yield* next(isLocked)).phase).toBe("locked");
    expect((yield* next(isUnlocked)).phase).toBe("unlocked");
    yield* locksAgain(sessionLock, next);
  }),
);

it.live("ends locked when a lock follows an unlock still waiting its turn", () =>
  Effect.gen(function* () {
    const { sessionLock, next, hints } = yield* lockedSession;
    const phases: Array<SessionLockState["phase"]> = [];
    yield* sessionLock.changes.pipe(
      Stream.runForEach(({ phase }) =>
        Effect.sync(() => {
          if (phases.at(-1) !== phase) {
            phases.push(phase);
          }
        }),
      ),
      Effect.forkScoped,
    );

    // Still locking, so the unlock waits on the compositor, and the lock after it cancels it, so
    // the session never unlocks in between.
    yield* sessionLock.lock("shortcut or CLI");
    const unlocked = yield* Effect.forkChild(sessionLock.unlock, { startImmediately: true });
    yield* sessionLock.lock("shortcut or CLI");

    expect((yield* next(isSettled)).phase).toBe("locked");
    yield* Fiber.join(unlocked);
    expect(hints).toEqual([true]);

    yield* sessionLock.unlock;
    expect((yield* next(isUnlocked)).phase).toBe("unlocked");
    // From the first lock on, as the recording may start after locking does.
    expect(phases.slice(phases.indexOf("locked"))).toEqual(["locked", "unlocked"]);
    yield* locksAgain(sessionLock, next);
  }),
);

it.live("locks again when a lock arrives while an unlock is still being finished", () =>
  Effect.gen(function* () {
    // `gtk4-session-lock` emits `unlocked` within `unlock()` itself, so the unlock is still in
    // flight only while logind hears the cleared hint. Holding that answer opens the gap.
    const clearing = yield* Deferred.make<void>();
    const cleared = yield* Deferred.make<void>();
    const hints: Array<boolean> = [];
    const logind = standInLogind((locked) =>
      Effect.gen(function* () {
        if (!locked) {
          yield* Deferred.succeed(clearing, undefined);
          yield* Deferred.await(cleared);
        }

        hints.push(locked);
      }),
    );
    const sessionLock = Context.get(
      yield* Layer.build(SessionLock.layer.pipe(Layer.provide(logind))),
      SessionLock,
    );
    const next = yield* watchStates(sessionLock.changes);
    yield* Effect.addFinalizer(() => sessionLock.unlock);
    expect((yield* next(() => true)).phase).toBe("unlocked");

    yield* sessionLock.lock("shortcut or CLI");
    expect((yield* next(isSettled)).phase).toBe("locked");

    const unlocked = yield* Effect.forkChild(sessionLock.unlock, { startImmediately: true });
    yield* Deferred.await(clearing);
    yield* sessionLock.lock("shortcut or CLI");
    yield* Deferred.succeed(cleared, undefined);

    yield* Fiber.join(unlocked);
    expect((yield* next(isSettled)).phase).toBe("unlocked");
    expect((yield* next(isSettled)).phase).toBe("locked");
    expect(hints).toEqual([true, false, true]);

    yield* sessionLock.unlock;
    expect((yield* next(isUnlocked)).phase).toBe("unlocked");
    yield* locksAgain(sessionLock, next);
  }),
);

it.live("lockAndWait waits until locked and returns straight away while already locked", () =>
  Effect.gen(function* () {
    const { sessionLock, next } = yield* lockedSession;

    yield* sessionLock.lockAndWait("logind");
    expect((yield* next(isLocked)).phase).toBe("locked");

    // Calling again while already locked settles straight away without hanging.
    yield* sessionLock.lockAndWait("logind");

    yield* sessionLock.unlock;
    expect((yield* next(isUnlocked)).phase).toBe("unlocked");
  }),
);

/** The lock surface on `connector`, held weakly so the test itself never keeps it alive. */
const weakSurface = (state: SessionLockState, connector: string) => {
  const entry = state.monitors.find(({ monitor }) => monitor.getConnector() === connector);
  assert(entry, `No lock surface on ${connector}`);
  return new WeakRef(entry.window);
};

it.live("lets go of a monitor's lock surface as soon as the monitor goes", () =>
  Effect.gen(function* () {
    const { sessionLock, next } = yield* lockedSession;
    const connector = (yield* Effect.promise(addMonitor)).getConnector();
    assert(connector, "The added monitor has no connector");

    yield* sessionLock.lock("shortcut or CLI");
    const surface = yield* next(
      (state) => state.phase === "locked" && state.monitors.length === 2,
    ).pipe(Effect.map((state) => weakSurface(state, connector)));

    swaymsg("output", connector, "disable");
    yield* next((state) => state.monitors.length === 1);

    // Still locked, so only letting go of it on removal frees it.
    yield* Effect.promise(() => waitForCollected(surface));
  }),
);

it.live("locks normally after a lock refused while another in the process holds it", () =>
  Effect.gen(function* () {
    const holder = yield* lockedSession;
    const { sessionLock, next, hints } = yield* lockedSession;

    // Another lock in this process already holds the session, so `gtk4-session-lock` refuses this
    // one itself, without asking the compositor.
    yield* holder.sessionLock.lock("shortcut or CLI");
    expect((yield* holder.next(isSettled)).phase).toBe("locked");

    yield* sessionLock.lock("shortcut or CLI");
    expect((yield* next(isUnlocked)).phase).toBe("unlocked");
    expect(hints).toEqual([true, false]);
    // Nothing to release, so it returns straight away and leaves the other lock alone.
    yield* sessionLock.unlock;

    yield* holder.sessionLock.unlock;
    expect((yield* holder.next(isUnlocked)).phase).toBe("unlocked");
    yield* locksAgain(sessionLock, next);
  }),
);

it.live("still tells logind it's locked when the shell stops right after asking to lock", () =>
  Effect.gen(function* () {
    const holder = yield* lockedSession;
    const hintStarted = yield* Deferred.make<void>();
    const hints: Array<boolean> = [];
    // Answers slowly, so the shell stops while it's still being told.
    const logind = standInLogind((locked) =>
      Deferred.succeed(hintStarted, undefined).pipe(
        Effect.andThen(Effect.sleep("200 millis")),
        Effect.andThen(Effect.sync(() => hints.push(locked))),
      ),
    );

    // Another lock in this process holds the session, so this one is refused and the test leaves
    // nothing locked behind. Setting the hint goes the same way either way.
    yield* holder.sessionLock.lock("shortcut or CLI");
    expect((yield* holder.next(isSettled)).phase).toBe("locked");

    yield* Effect.scoped(
      Effect.gen(function* () {
        const sessionLock = Context.get(
          yield* Layer.build(SessionLock.layer.pipe(Layer.provide(logind))),
          SessionLock,
        );
        yield* sessionLock.lock("shortcut or CLI");
        yield* Deferred.await(hintStarted);
      }),
    );
    expect(hints).toEqual([true]);

    yield* holder.sessionLock.unlock;
    expect((yield* holder.next(isUnlocked)).phase).toBe("unlocked");
  }),
);
