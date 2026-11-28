import { expect, it, vi } from "@effect/vitest";
import { Effect, Layer, Logger } from "effect";
import { Notifications } from "./notifications.ts";

it.effect("sends a desktop notification over org.freedesktop.Notifications without errors", () =>
  Effect.gen(function* () {
    const log = vi.fn();
    const logger = Logger.make(log);

    yield* Notifications.use((notifications) =>
      notifications.send({
        summary: "Backup failed",
        body: "exit code 1",
        iconName: "dialog-error-symbolic",
      }),
    ).pipe(Effect.provide(Layer.mergeAll(Notifications.layer, Logger.layer([logger]))));

    expect(log).not.toHaveBeenCalled();
  }),
);
