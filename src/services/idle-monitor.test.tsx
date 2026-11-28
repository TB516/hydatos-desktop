import { expect, it } from "@effect/vitest";
import { Duration, Effect, Stream } from "effect";
import { IdleMonitor } from "./idle-monitor.ts";

// Runs against the test worker's headless sway, which has a seat that nobody touches.
it.live("reports idled over the compositor's Wayland socket once the timeout passes", () =>
  Effect.gen(function* () {
    const idleMonitor = yield* IdleMonitor;
    const events = yield* idleMonitor
      .watch(Duration.millis(100))
      .pipe(Stream.take(1), Stream.runCollect, Effect.timeout("5 seconds"));

    expect(events).toEqual(["idled"]);
  }).pipe(Effect.provide(IdleMonitor.layer)),
);
