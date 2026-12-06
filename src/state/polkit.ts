import { Effect, Stream } from "effect";
import { Polkit } from "../services/polkit/polkit.ts";
import type { PolkitPrompt } from "../services/polkit/queue.ts";
import { shellRuntime } from "./runtime.ts";

export type { PolkitPrompt };

/** Registers the Polkit authentication agent on the system D-Bus while mounted. */
export const polkitAgent = shellRuntime.atom(Polkit.use((service) => service.runAgent));

/** The active Polkit password prompt, or null when no authorization is pending. */
export const polkitPrompt = shellRuntime.atom(
  Stream.unwrap(Polkit.useSync((service) => service.prompt)),
);

/** Submits a password response for an active Polkit prompt. */
export const submitPolkitAuth = shellRuntime.fn(
  Effect.fn("submitPolkitAuth")(function* (input: {
    readonly cookie: string;
    readonly uid: number;
    readonly password: string;
  }) {
    const polkit = yield* Polkit;
    yield* polkit.submit(input.cookie, input.uid, input.password);
  }),
);

/** Cancels a pending Polkit prompt. */
export const cancelPolkitAuth = shellRuntime.fn(
  Effect.fn("cancelPolkitAuth")(function* (cookie: string) {
    const polkit = yield* Polkit;
    yield* polkit.cancel(cookie);
  }),
);
