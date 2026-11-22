import { Effect, Layer, Logger } from "effect";
import { expect, test, vi } from "vitest";
import { Notifications } from "./notifications.ts";

test("sends a desktop notification over org.freedesktop.Notifications without errors", async () => {
  const log = vi.fn();
  const logger = Logger.make(log);

  await Effect.runPromise(
    Notifications.use((notifications) =>
      notifications.send({
        summary: "Backup failed",
        body: "exit code 1",
        iconName: "dialog-error-symbolic",
      }),
    ).pipe(Effect.provide(Layer.mergeAll(Notifications.layer, Logger.layer([logger])))),
  );

  expect(log).not.toHaveBeenCalled();
});
