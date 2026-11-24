import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, test, vi } from "vitest";
import { osdState, quickSettingsOpen, showOsd } from "./osd.ts";

afterEach(() => {
  vi.useRealTimers();
});

test("shows an OSD pill, clamps its level, and hides it after 1.5 seconds", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  registry.mount(osdState);
  registry.mount(showOsd);

  registry.set(showOsd, { iconName: "audio-volume-high-symbolic", level: 1.4 });
  expect(registry.get(osdState)).toEqual({
    iconName: "audio-volume-high-symbolic",
    level: 1,
  });

  await vi.advanceTimersByTimeAsync(1_499);
  expect(registry.get(osdState)).not.toBeNull();

  await vi.advanceTimersByTimeAsync(1);
  expect(registry.get(osdState)).toBeNull();
});

test("suppresses the OSD while Quick Settings is open", () => {
  const registry = AtomRegistry.make();
  registry.mount(osdState);
  registry.mount(showOsd);

  registry.set(quickSettingsOpen, true);
  registry.set(showOsd, { iconName: "display-brightness-symbolic", level: 0.5 });

  expect(registry.get(osdState)).toBeNull();
});
