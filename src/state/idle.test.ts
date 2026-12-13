import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Layer, Queue, Schedule, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Battery } from "../services/battery.ts";
import type { BatteryState } from "../services/battery.ts";
import { Brightness } from "../services/brightness.ts";
import { makeBacklight, standInLogind } from "../../tests/fixtures/brightness.ts";
import type { LogindCall } from "../../tests/fixtures/brightness.ts";
import { IdleMonitor } from "../services/idle-monitor.ts";
import type { IdleEvent } from "../services/idle-monitor.ts";
import { Logind } from "../services/logind.ts";
import { SessionLock } from "../services/session-lock.ts";
import { defaultSettings } from "../services/settings/resolve.ts";
import { runIdle } from "./idle.ts";
import type { IdleProfile } from "./idle.ts";

/** An idle notification idle asked for, with a queue to send its events. */
type IdleWatch = {
  readonly timeout: Duration.Duration;
  readonly events: Queue.Queue<IdleEvent>;
};

/**
 * Starts the idle steps for the test's scope, with the default timeouts or `battery`'s, locking
 * unless `locks` is off, a laptop backlight at `brightness` out of 200 (or none), a screen off
 * command that touches `screensOffPath` when `screenOff` is set, and logind's `sleep` inhibitors
 * from `sleepInhibited` (none by default).
 *
 * Stand-ins, since neither test tier has these yet: the compositor's idle notifications, which
 * take minutes and are covered by IdleMonitor's own compositor test; UPower's battery;
 * logind (see `standInLogind`); and the session lock, which needs GTK and is covered by the lock
 * screen's component test. Time is the test's `TestClock`, while file and process I/O stay real.
 */
const startIdle = Effect.fnUntraced(function* (options: {
  readonly onBattery: boolean;
  readonly brightness: number | null;
  readonly screenOff: boolean;
  readonly sleepInhibited?: Stream.Stream<boolean>;
  readonly battery?: IdleProfile;
  readonly locks?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped();
  const backlightDir = `${root}/backlight`;
  const screensOffPath = `${root}/screens-off`;

  if (options.brightness !== null) {
    yield* makeBacklight(fs, backlightDir, {
      name: "acpi_video0",
      type: "firmware",
      brightness: options.brightness,
      maxBrightness: 200,
    });
  }

  const logindCalls = yield* Queue.unbounded<LogindCall>();
  const watches = yield* Queue.unbounded<IdleWatch>();
  const powerSource = yield* Queue.unbounded<boolean>();
  yield* Queue.offer(powerSource, options.onBattery);
  let locks = 0;

  const standIns = Layer.mergeAll(
    Layer.succeed(
      IdleMonitor,
      IdleMonitor.of({
        watch: (timeout) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const events = yield* Queue.unbounded<IdleEvent>();
              yield* Queue.offer(watches, { timeout, events });
              return Stream.fromQueue(events);
            }),
          ),
      }),
    ),
    Layer.succeed(
      Battery,
      Battery.of({ changes: Stream.fromQueue(powerSource).pipe(Stream.map(laptopBattery)) }),
    ),
    Layer.succeed(
      SessionLock,
      SessionLock.of({
        changes: Stream.empty,
        lock: () =>
          Effect.sync(() => {
            locks++;
          }),
        lockAndWait: () =>
          Effect.sync(() => {
            locks++;
          }),
        unlock: Effect.void,
      }),
    ),
    Layer.succeed(Logind, standInLogind(fs, backlightDir, logindCalls, options.sleepInhibited)),
  );

  const settings = {
    ...defaultSettings.idle,
    battery: options.battery ?? defaultSettings.idle.battery,
    screenOffCommand: options.screenOff ? (["touch", screensOffPath] as const) : null,
  };

  yield* runIdle(settings, options.locks ?? true).pipe(
    Effect.provide(Brightness.layerAt(backlightDir).pipe(Layer.provideMerge(standIns))),
    Effect.forkScoped,
  );

  return {
    /** Each call idle made to logind, oldest first. */
    logindCalls,
    /** How many times idle asked for the session lock. */
    locks: () => locks,
    /** Each idle notification idle asked for, oldest first. */
    watches,
    powerSource,
    /** Whether the screen off command has touched its file yet. */
    screensOff: fs.exists(screensOffPath),
  };
});

/** A laptop's battery, on battery power or charging. */
function laptopBattery(onBattery: boolean): BatteryState {
  return {
    present: true,
    onBattery,
    percentage: 50,
    state: onBattery ? "discharging" : "charging",
    timeToEmptySeconds: null,
    timeToFullSeconds: null,
    iconName: "battery-good-symbolic",
    peripherals: [],
  };
}

const backlight = (value: number) => ({ subsystem: "backlight", device: "acpi_video0", value });

it.effect(
  "on battery, dims at 3 minutes, locks and turns the screens off at 5, suspends at 15, and restores brightness on input",
  () =>
    Effect.gen(function* () {
      const idle = yield* startIdle({ onBattery: true, brightness: 150, screenOff: true });
      const watch = yield* Queue.take(idle.watches);

      expect(watch.timeout).toEqual(Duration.minutes(3));

      // Idle reaches its next sleep in the same run as the dim call, before the test resumes from
      // taking the call, so the clock moves on from the moment it dimmed.
      yield* Queue.offer(watch.events, "idled");
      expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(40));

      yield* TestClock.adjust("119 seconds");
      expect(idle.locks()).toBe(0);
      expect(yield* idle.screensOff).toBe(false);

      yield* TestClock.adjust("1 second");
      expect(idle.locks()).toBe(1);
      // `touch` runs on real time, so this waits in real time for its file.
      yield* idle.screensOff.pipe(
        Effect.repeat({ until: (exists) => exists, schedule: Schedule.spaced("10 millis") }),
        TestClock.withLive,
      );

      yield* TestClock.adjust("599 seconds");
      expect(yield* Queue.size(idle.logindCalls)).toBe(0);

      yield* TestClock.adjust("1 second");
      expect(yield* Queue.take(idle.logindCalls)).toBe("suspend");

      yield* Queue.offer(watch.events, "resumed");
      expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(150));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "on AC, dims at 4 minutes and never suspends, and unplugging starts over with battery timeouts",
  () =>
    Effect.gen(function* () {
      const idle = yield* startIdle({ onBattery: false, brightness: 150, screenOff: false });
      const acWatch = yield* Queue.take(idle.watches);

      expect(acWatch.timeout).toEqual(Duration.minutes(4));

      yield* Queue.offer(acWatch.events, "idled");
      expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(40));

      yield* TestClock.adjust("1 minute");
      expect(idle.locks()).toBe(1);

      yield* TestClock.adjust("1 hour");
      expect(yield* Queue.size(idle.logindCalls)).toBe(0);

      yield* Queue.offer(idle.powerSource, true);
      const batteryWatch = yield* Queue.take(idle.watches);
      expect(batteryWatch.timeout).toEqual(Duration.minutes(3));
      expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(150));

      yield* Queue.offer(batteryWatch.events, "idled");
      expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(40));

      yield* TestClock.adjust("12 minutes");
      expect(idle.locks()).toBe(2);
      expect(yield* Queue.take(idle.logindCalls)).toBe("suspend");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("still locks without a backlight to dim", () =>
  Effect.gen(function* () {
    const idle = yield* startIdle({ onBattery: true, brightness: null, screenOff: false });
    const watch = yield* Queue.take(idle.watches);

    yield* Queue.offer(watch.events, "idled");

    // Nothing shows when idle has found no backlight and started waiting to lock, so the clock
    // moves on in steps, letting real time pass for the backlight lookup, until it locks.
    while (idle.locks() === 0) {
      yield* TestClock.adjust("10 seconds");
      yield* TestClock.withLive(Effect.sleep("10 millis"));
    }

    expect(yield* Queue.size(idle.logindCalls)).toBe(0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

/**
 * Starts idle on battery with logind's `sleep` inhibitors from a queue the test fills, and takes
 * it through dimming and locking to the moment it would suspend, 15 minutes in.
 */
const idleUntilSuspend = Effect.fnUntraced(function* (inhibited: boolean) {
  const inhibitors = yield* Queue.unbounded<boolean>();
  yield* Queue.offer(inhibitors, inhibited);
  const idle = yield* startIdle({
    onBattery: true,
    brightness: 150,
    screenOff: false,
    sleepInhibited: Stream.fromQueue(inhibitors),
  });
  const watch = yield* Queue.take(idle.watches);

  yield* Queue.offer(watch.events, "idled");
  expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(40));

  yield* TestClock.adjust("12 minutes");
  expect(idle.locks()).toBe(1);

  return { ...idle, inhibitors, watch };
});

it.effect("waits for a sleep inhibitor to go, then a minute more, before suspending", () =>
  Effect.gen(function* () {
    const idle = yield* idleUntilSuspend(true);

    yield* TestClock.adjust("1 hour");
    expect(yield* Queue.size(idle.logindCalls)).toBe(0);

    yield* Queue.offer(idle.inhibitors, false);
    yield* TestClock.adjust("59 seconds");
    expect(yield* Queue.size(idle.logindCalls)).toBe(0);

    yield* TestClock.adjust("1 second");
    expect(yield* Queue.take(idle.logindCalls)).toBe("suspend");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("starts the minute over when a sleep inhibitor comes back during it", () =>
  Effect.gen(function* () {
    const idle = yield* idleUntilSuspend(true);

    yield* Queue.offer(idle.inhibitors, false);
    yield* TestClock.adjust("30 seconds");
    yield* Queue.offer(idle.inhibitors, true);
    yield* TestClock.adjust("1 hour");
    expect(yield* Queue.size(idle.logindCalls)).toBe(0);

    yield* Queue.offer(idle.inhibitors, false);
    yield* TestClock.adjust("59 seconds");
    expect(yield* Queue.size(idle.logindCalls)).toBe(0);

    yield* TestClock.adjust("1 second");
    expect(yield* Queue.take(idle.logindCalls)).toBe("suspend");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("input while waiting on a sleep inhibitor stops suspending and restores brightness", () =>
  Effect.gen(function* () {
    const idle = yield* idleUntilSuspend(true);

    yield* Queue.offer(idle.inhibitors, false);
    yield* TestClock.adjust("30 seconds");
    yield* Queue.offer(idle.watch.events, "resumed");
    expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(150));

    yield* TestClock.adjust("1 hour");
    expect(yield* Queue.size(idle.logindCalls)).toBe(0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "plugging in while waiting on a sleep inhibitor stops suspending and restores brightness",
  () =>
    Effect.gen(function* () {
      const idle = yield* idleUntilSuspend(true);

      yield* Queue.offer(idle.powerSource, false);
      expect(yield* Queue.take(idle.logindCalls)).toEqual(backlight(150));

      yield* Queue.offer(idle.inhibitors, false);
      yield* TestClock.adjust("1 hour");
      expect(yield* Queue.size(idle.logindCalls)).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "with dimming off, watches for the lock step, then locks and turns the screens off without locking when the lock screen is off",
  () =>
    Effect.gen(function* () {
      const idle = yield* startIdle({
        onBattery: true,
        brightness: 150,
        screenOff: true,
        locks: false,
        battery: {
          dimAfter: null,
          lockAfter: Duration.minutes(5),
          suspendAfter: Duration.minutes(6),
        },
      });
      const watch = yield* Queue.take(idle.watches);

      expect(watch.timeout).toEqual(Duration.minutes(5));

      yield* Queue.offer(watch.events, "idled");
      yield* idle.screensOff.pipe(
        Effect.repeat({ until: (exists) => exists, schedule: Schedule.spaced("10 millis") }),
        TestClock.withLive,
      );
      expect(idle.locks()).toBe(0);

      yield* TestClock.adjust("59 seconds");
      expect(yield* Queue.size(idle.logindCalls)).toBe(0);

      yield* TestClock.adjust("1 second");
      expect(yield* Queue.take(idle.logindCalls)).toBe("suspend");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("with every step off, never watches for idle", () =>
  Effect.gen(function* () {
    const idle = yield* startIdle({
      onBattery: true,
      brightness: 150,
      screenOff: false,
      battery: { dimAfter: null, lockAfter: null, suspendAfter: null },
    });

    yield* TestClock.adjust("1 day");
    expect(yield* Queue.size(idle.watches)).toBe(0);

    // Plugging in still follows the AC profile's timeouts.
    yield* Queue.offer(idle.powerSource, false);
    expect((yield* Queue.take(idle.watches)).timeout).toEqual(Duration.minutes(4));
  }).pipe(Effect.provide(NodeServices.layer)),
);
