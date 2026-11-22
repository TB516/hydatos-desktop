import { DateTime } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, test, vi } from "vitest";
import { currentTime, formatClockTime } from "./clock.ts";

afterEach(() => {
  vi.useRealTimers();
});

test("formats times on a 12-hour clock", () => {
  expect(formatClockTime(DateTime.makeUnsafe("2026-11-20T00:05:00Z"))).toBe("12:05 AM");
  expect(formatClockTime(DateTime.makeUnsafe("2026-11-20T15:07:00Z"))).toBe("3:07 PM");
});

test("moves to the next minute when it starts", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-20T15:07:59Z") });
  const registry = AtomRegistry.make();
  registry.mount(currentTime);

  const shownTime = () => formatClockTime(AsyncResult.getOrThrow(registry.get(currentTime)));

  expect(shownTime()).toBe("3:07 PM");

  await vi.advanceTimersByTimeAsync(999);
  expect(shownTime()).toBe("3:07 PM");

  await vi.advanceTimersByTimeAsync(1);
  expect(shownTime()).toBe("3:08 PM");
});
