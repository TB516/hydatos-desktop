// Watching a service's state stream across changes, for tests that check it follows them.

import { Effect, Queue, Stream } from "effect";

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

  return (predicate: (state: A) => boolean) =>
    Queue.take(states).pipe(Effect.repeat({ until: predicate }), Effect.timeout("5 seconds"));
});
