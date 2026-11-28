import { NodeServices } from "@effect/platform-node";
import { Duration, Effect, Fiber, FileSystem, Layer, Queue, Stream } from "effect";
import { afterEach, expect, test, vi } from "vitest";
import { Battery, type BatteryState } from "../services/battery.ts";
import { Brightness } from "../services/brightness.ts";
import { type LogindCall, makeBacklight, standInLogind } from "../../tests/fixtures/brightness.ts";
import { IdleMonitor, type IdleEvent } from "../services/idle-monitor.ts";
import { Logind } from "../services/logind.ts";
import { SessionLock } from "../services/session-lock.ts";
import { defaultIdleSettings, runIdle } from "./idle.ts";

type IdleHarness = {
  readonly root: string;
  readonly logindCalls: Array<LogindCall>;
  /** How many times idle asked for the session lock. */
  readonly locks: () => number;
  /** Each idle notification idle asked for, newest last, with a queue to send its events. */
  readonly watches: Array<{
    readonly timeout: Duration.Duration;
    readonly events: Queue.Queue<IdleEvent>;
  }>;
  readonly powerSource: Queue.Queue<boolean>;
  readonly fiber: Fiber.Fiber<void, unknown>;
};

let running: IdleHarness | null = null;

afterEach(async () => {
  vi.useRealTimers();

  if (running !== null) {
    await Effect.runPromise(Fiber.interrupt(running.fiber));
    await Effect.runPromise(
      FileSystem.FileSystem.use((fs) => fs.remove(running?.root ?? "", { recursive: true })).pipe(
        Effect.provide(NodeServices.layer),
      ),
    );
    running = null;
  }
});

/**
 * Starts the idle steps with the default timeouts, a laptop backlight at `brightness` out of 200
 * (or none), and a screen off command that touches `<root>/screens-off` when `screenOff` is set.
 *
 * Stand-ins, since neither test tier has these yet: the compositor's idle notifications, which
 * take minutes and are covered by IdleMonitor's own compositor test; UPower's battery;
 * logind (see `standInLogind`); and the session lock, which needs GTK and is covered by the lock
 * screen's component test. Fake timers only replace `setTimeout` and `Date`, so Effect's
 * scheduler and file and process I/O stay real.
 */
async function startIdle(options: {
  readonly onBattery: boolean;
  readonly brightness: number | null;
  readonly screenOff: boolean;
}): Promise<IdleHarness> {
  const logindCalls: Array<LogindCall> = [];
  const watches: Array<IdleHarness["watches"][number]> = [];
  let locks = 0;

  const powerSource = Effect.runSync(Queue.unbounded<boolean>());
  Queue.offerUnsafe(powerSource, options.onBattery);

  const root = await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectory();

      if (options.brightness !== null) {
        yield* makeBacklight(fs, `${dir}/backlight`, {
          name: "acpi_video0",
          type: "firmware",
          brightness: options.brightness,
          maxBrightness: 200,
        });
      }

      return dir;
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  const standIns = Layer.mergeAll(
    Layer.succeed(
      IdleMonitor,
      IdleMonitor.of({
        watch: (timeout) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const events = yield* Queue.unbounded<IdleEvent>();
              watches.push({ timeout, events });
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
        lock: Effect.sync(() => {
          locks++;
        }),
        unlock: Effect.void,
        assignWindow: () => Effect.void,
      }),
    ),
  );

  const logindLayer = Layer.effect(
    Logind,
    FileSystem.FileSystem.useSync((fs) => standInLogind(fs, `${root}/backlight`, logindCalls)),
  );

  const settings = {
    ...defaultIdleSettings,
    screenOffCommand: options.screenOff ? (["touch", `${root}/screens-off`] as const) : null,
  };

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  const fiber = Effect.runFork(
    runIdle(settings).pipe(
      Effect.provide(
        Layer.mergeAll(standIns, Brightness.layerAt(`${root}/backlight`)).pipe(
          Layer.provideMerge(logindLayer),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  );

  running = { root, logindCalls, locks: () => locks, watches, powerSource, fiber };
  await expect.poll(() => watches.length).toBe(1);
  return running;
}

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
  };
}

function latestWatch(idle: IdleHarness) {
  const watch = idle.watches.at(-1);

  if (watch === undefined) {
    throw new Error("Idle isn't watching for idle time");
  }

  return watch;
}

const screensOff = (idle: IdleHarness) =>
  Effect.runPromise(
    FileSystem.FileSystem.use((fs) => fs.exists(`${idle.root}/screens-off`)).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );

const backlight = (value: number) => ({ subsystem: "backlight", device: "acpi_video0", value });

/** Moves fake time on. Checks keep a second's margin, since `expect.poll` also moves it a bit. */
const advance = (duration: Duration.Input) =>
  vi.advanceTimersByTimeAsync(Duration.toMillis(Duration.fromInputUnsafe(duration)));

test("on battery, dims at 3 minutes, locks and turns the screens off at 5, suspends at 15, and restores brightness on input", async () => {
  const idle = await startIdle({ onBattery: true, brightness: 150, screenOff: true });

  expect(latestWatch(idle).timeout).toEqual(Duration.minutes(3));

  Queue.offerUnsafe(latestWatch(idle).events, "idled");
  await expect.poll(() => idle.logindCalls).toEqual([backlight(40)]);

  await advance("119 seconds");
  expect(idle.locks()).toBe(0);
  expect(await screensOff(idle)).toBe(false);

  await advance("2 seconds");
  expect(idle.locks()).toBe(1);
  await expect.poll(() => screensOff(idle)).toBe(true);

  await advance("598 seconds");
  expect(idle.logindCalls).toEqual([backlight(40)]);

  await advance("2 seconds");
  expect(idle.logindCalls).toEqual([backlight(40), "suspend"]);

  Queue.offerUnsafe(latestWatch(idle).events, "resumed");
  await expect.poll(() => idle.logindCalls).toEqual([backlight(40), "suspend", backlight(150)]);
});

test("on AC, dims at 4 minutes and never suspends, and unplugging starts over with battery timeouts", async () => {
  const idle = await startIdle({ onBattery: false, brightness: 150, screenOff: false });

  expect(latestWatch(idle).timeout).toEqual(Duration.minutes(4));

  Queue.offerUnsafe(latestWatch(idle).events, "idled");
  await expect.poll(() => idle.logindCalls).toEqual([backlight(40)]);

  await advance("61 seconds");
  expect(idle.locks()).toBe(1);

  await advance("1 hour");
  expect(idle.logindCalls).toEqual([backlight(40)]);

  Queue.offerUnsafe(idle.powerSource, true);
  await expect
    .poll(() => idle.watches.map((watch) => watch.timeout))
    .toEqual([Duration.minutes(4), Duration.minutes(3)]);
  await expect.poll(() => idle.logindCalls).toEqual([backlight(40), backlight(150)]);

  Queue.offerUnsafe(latestWatch(idle).events, "idled");
  await expect.poll(() => idle.logindCalls).toEqual([backlight(40), backlight(150), backlight(40)]);

  await advance("721 seconds");
  expect(idle.locks()).toBe(2);
  expect(idle.logindCalls.at(-1)).toBe("suspend");
});

test("still locks without a backlight to dim", async () => {
  const idle = await startIdle({ onBattery: true, brightness: null, screenOff: false });

  Queue.offerUnsafe(latestWatch(idle).events, "idled");
  await expect
    .poll(async () => {
      await advance("10 seconds");
      return idle.locks();
    })
    .toBe(1);

  expect(idle.logindCalls).toEqual([]);
});
