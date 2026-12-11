import { Effect, Layer, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, test, vi } from "vitest";
import { Logind } from "../services/logind.ts";
import { powerConfirmation, requestPowerAction } from "./power.ts";
import { shellRuntime } from "./runtime.ts";

afterEach(() => {
  vi.useRealTimers();
});

// A stand-in logind, so a test never reboots the machine.
function startCountdown() {
  vi.useFakeTimers();
  const reboot = vi.fn(() => {});

  const logind = Layer.succeed(
    Logind,
    Logind.of({
      session: Effect.succeed(null),
      lockEvents: Stream.empty,
      lockedHint: Effect.succeed(false),
      setLockedHint: () => Effect.void,
      sleepInhibited: Stream.make(false),
      setBrightness: () => Effect.void,
      suspend: Effect.void,
      reboot: Effect.sync(reboot),
      powerOff: Effect.void,
      logout: Effect.void,
    }),
  );

  const registry = AtomRegistry.make({ initialValues: [[shellRuntime.layer, logind]] });
  registry.mount(powerConfirmation);
  registry.set(requestPowerAction, "restart");

  return { registry, reboot };
}

test("runs the action when the minute-long countdown runs out", async () => {
  const { registry, reboot } = startCountdown();

  await vi.advanceTimersByTimeAsync(0);
  expect(registry.get(powerConfirmation)).toEqual({ action: "restart", secondsLeft: 60 });

  await vi.advanceTimersByTimeAsync(59_000);
  expect(registry.get(powerConfirmation)).toEqual({ action: "restart", secondsLeft: 1 });
  expect(reboot).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1000);
  expect(registry.get(powerConfirmation)).toBeNull();
  expect(reboot).toHaveBeenCalledOnce();
});

test("never runs the action after it's cancelled", async () => {
  const { registry, reboot } = startCountdown();

  await vi.advanceTimersByTimeAsync(10_000);
  registry.set(requestPowerAction, Atom.Reset);
  expect(registry.get(powerConfirmation)).toBeNull();

  await vi.advanceTimersByTimeAsync(60_000);
  expect(registry.get(powerConfirmation)).toBeNull();
  expect(reboot).not.toHaveBeenCalled();
});
