import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { expect, it, vi } from "@effect/vitest";
import { Duration, Effect, Fiber, FileSystem, Layer, Logger, Stream } from "effect";
import * as Socket from "effect/socket/Socket";
import { IdleMonitor } from "./idle-monitor.ts";

const unavailable = expect.objectContaining({ message: ["Idle monitoring is unavailable"] });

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

it.live(
  "stops quietly when swapped or stopped, as on switching to battery or turning on Keep Awake",
  () =>
    Effect.gen(function* () {
      const log = vi.fn();

      // Each element swaps in a new watch, like the idle steps do on switching to battery, and
      // interrupting stops the last one, like turning on Keep Awake does.
      yield* Effect.gen(function* () {
        const idleMonitor = yield* IdleMonitor;
        const watching = yield* Stream.make("ac", "battery").pipe(
          Stream.tap(() => Effect.sleep("300 millis")),
          Stream.switchMap(() => idleMonitor.watch(Duration.hours(1))),
          Stream.runDrain,
          Effect.forkChild,
        );
        yield* Effect.sleep("900 millis");
        yield* Fiber.interrupt(watching);
      }).pipe(Effect.provide(Layer.mergeAll(IdleMonitor.layer, Logger.layer([Logger.make(log)]))));

      expect(log).not.toHaveBeenCalled();
    }),
);

// The compositor is a stand-in because sway can't be made to drop one client's connection.
it.live("warns when the compositor hangs up", () =>
  Effect.gen(function* () {
    const log = vi.fn();
    const fs = yield* FileSystem.FileSystem;
    // Under /tmp, since socket paths stop at 108 bytes.
    const dir = yield* fs.makeTempDirectoryScoped({ directory: "/tmp" });
    const path = `${dir}/wayland-0`;
    const server = yield* NodeSocketServer.make({ path });
    // Releasing the reader closes the connection from the compositor's side.
    yield* server
      .run((socket) => Effect.scoped(Socket.readerBytes(socket)))
      .pipe(Effect.forkScoped);

    const previousDisplay = process.env.WAYLAND_DISPLAY;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        process.env.WAYLAND_DISPLAY = path;
      }),
      () =>
        Effect.sync(() => {
          if (previousDisplay === undefined) {
            delete process.env.WAYLAND_DISPLAY;
            return;
          }

          process.env.WAYLAND_DISPLAY = previousDisplay;
        }),
    );

    yield* IdleMonitor.use((idle) => idle.watch(Duration.hours(1)).pipe(Stream.runDrain)).pipe(
      Effect.timeout("5 seconds"),
      Effect.provide(Layer.mergeAll(IdleMonitor.layer, Logger.layer([Logger.make(log)]))),
    );

    expect(log).toHaveBeenCalledWith(unavailable);
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);
