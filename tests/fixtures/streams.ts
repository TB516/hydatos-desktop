// Watching a service's state stream across changes, for tests that check it follows them.

import { Effect, Queue, Stream } from "effect";
import type { Cause } from "effect";

/**
 * Subscribes to `changes` once for the scope, and returns a way to wait for the next state that
 * matches a predicate. A fresh subscription would read the latest state on its own, so only one
 * kept across a change shows that the service noticed it.
 */
export const watchStates = Effect.fn("watchStates")(function* <A>(changes: Stream.Stream<A>) {
  const states = yield* Queue.unbounded<A>();
  yield* changes.pipe(
    Stream.runForEach((state) => Queue.offer(states, state)),
    Effect.forkScoped,
  );

  const next: NextState<A> = (predicate) =>
    Queue.take(states).pipe(Effect.repeat({ until: predicate }), Effect.timeout("5 seconds"));
  return next;
});

/** Waits for the next state that matches `predicate`, failing after five seconds. */
export type NextState<A> = (
  predicate: (state: A) => boolean,
) => Effect.Effect<A, Cause.TimeoutError>;
