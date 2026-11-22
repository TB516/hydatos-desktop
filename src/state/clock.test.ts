import { DateTime, Effect, Layer, Queue, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, test, vi } from "vitest";
import { TimeZone } from "../services/timezone.ts";
import { currentTime, formatClockTime } from "./clock.ts";
import { shellRuntime } from "./runtime.ts";

afterEach(() => {
  vi.useRealTimers();
});

test("formats times on a 12-hour clock", () => {
  const utc = DateTime.zoneMakeNamedUnsafe("UTC");

  expect(formatClockTime(DateTime.setZone(DateTime.makeUnsafe("2026-11-20T00:05:00Z"), utc))).toBe(
    "12:05 AM",
  );
  expect(formatClockTime(DateTime.setZone(DateTime.makeUnsafe("2026-11-20T15:07:00Z"), utc))).toBe(
    "3:07 PM",
  );
});

test("moves to the next minute when it starts", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-20T15:07:59Z") });
  const registry = AtomRegistry.make();
  registry.mount(currentTime);
  await vi.advanceTimersByTimeAsync(0);

  const shownTime = () => formatClockTime(AsyncResult.getOrThrow(registry.get(currentTime)));

  expect(shownTime()).toBe("3:07 PM");

  await vi.advanceTimersByTimeAsync(999);
  expect(shownTime()).toBe("3:07 PM");

  await vi.advanceTimersByTimeAsync(1);
  expect(shownTime()).toBe("3:08 PM");
});

test("updates immediately when the time zone changes", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-20T15:07:00Z") });
  let pushZone: ((zone: DateTime.TimeZone) => void) | undefined;

  // Uses a stand-in zone stream because a test can't change the host's system time zone.
  const changes = Stream.callback<DateTime.TimeZone>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, DateTime.zoneMakeNamedUnsafe("UTC"));
      pushZone = (zone) => {
        Queue.offerUnsafe(queue, zone);
      };
    }),
  );

  const registry = AtomRegistry.make({
    initialValues: [[shellRuntime.layer, Layer.succeed(TimeZone, TimeZone.of({ changes }))]],
  });
  registry.mount(currentTime);
  await vi.advanceTimersByTimeAsync(0);

  const shownTime = () => formatClockTime(AsyncResult.getOrThrow(registry.get(currentTime)));

  expect(shownTime()).toBe("3:07 PM");

  pushZone?.(DateTime.zoneMakeNamedUnsafe("America/New_York"));
  await vi.advanceTimersByTimeAsync(0);

  expect(shownTime()).toBe("10:07 AM");
});
