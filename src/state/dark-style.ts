import { Cause, Effect, Stream } from "effect";
import { DarkStyle } from "../services/dark-style.ts";
import type { DarkStyleState } from "../services/dark-style.ts";
import { shellRuntime } from "./runtime.ts";

export type { DarkStyleState };

/** Whether apps are asked to use their dark style, updated as it changes. */
export const darkStyleState = shellRuntime.atom(
  Stream.unwrap(DarkStyle.useSync((darkStyle) => darkStyle.changes)),
);

/** Turns the dark style on or off. Failures go to the journal. */
export const setDarkStyleEnabled = shellRuntime.fn(
  Effect.fn("setDarkStyleEnabled")(function* (enabled: boolean) {
    const darkStyle = yield* DarkStyle;
    yield* darkStyle
      .setEnabled(enabled)
      .pipe(
        Effect.catchTag("DarkStyleCallFailed", (error) =>
          Effect.logError("Changing the dark style failed", Cause.fail(error)),
        ),
      );
  }),
);
