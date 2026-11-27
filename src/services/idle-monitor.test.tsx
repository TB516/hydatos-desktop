import { Duration, Effect, Stream } from "effect";
import { expect, test } from "vitest";
import { IdleMonitor } from "./idle-monitor.ts";

// Runs against the test worker's headless sway, which has a seat that nobody touches.
test("reports idled over the compositor's Wayland socket once the timeout passes", async () => {
  const events = await Effect.runPromise(
    IdleMonitor.use((idleMonitor) =>
      idleMonitor.watch(Duration.millis(100)).pipe(Stream.take(1), Stream.runCollect),
    ).pipe(Effect.timeout("5 seconds"), Effect.provide(IdleMonitor.layer)),
  );

  expect(events).toEqual(["idled"]);
});
