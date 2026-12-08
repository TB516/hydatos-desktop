import { Effect, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Tailscale } from "../services/tailscale.ts";
import type {
  TailscaleLocation,
  TailscalePeer,
  TailscaleProfile,
  TailscaleState,
} from "../services/tailscale.ts";
import { shellRuntime } from "./runtime.ts";
import { moduleEnabled } from "./settings.ts";

export type { TailscaleLocation, TailscalePeer, TailscaleProfile, TailscaleState };

/**
 * Sends a failed change to the journal. A refusal also sets the state's `operatorRequired`, which
 * the drawer explains.
 */
const logFailure = { log: "Error", message: "Changing Tailscale failed" } as const;

/** Tailscale's state from `tailscaled`, updated as it changes. */
export const tailscaleState = shellRuntime.atom(
  Stream.unwrap(Tailscale.useSync((tailscale) => tailscale.changes)),
);

// Before the machine is logged in, there's nothing for the toggle to do.
const unenrolledStates: ReadonlySet<string> = new Set(["NoState", "NeedsLogin"]);

/**
 * Tailscale's state for its quick toggle, or null to hide the toggle: while the module is off,
 * before the state loads, without `tailscaled`, and before the machine is logged in. Only follows
 * `tailscaled` while the module is on.
 */
export const tailscaleTile = Atom.make((get): TailscaleState | null => {
  if (!get(moduleEnabled("tailscale"))) {
    return null;
  }

  const result = get(tailscaleState);

  if (!AsyncResult.isSuccess(result)) {
    return null;
  }

  const tailscale = result.value;

  if (
    !tailscale.available ||
    tailscale.backendState === null ||
    unenrolledStates.has(tailscale.backendState)
  ) {
    return null;
  }

  return tailscale;
});

const COPIED_FEEDBACK_MS = 1500;

/** The Tailscale address just copied to the clipboard, while the drawer says so, or null. */
export const copiedTailscaleAddress = Atom.make<string | null>(null);

/**
 * Marks `address` as copied for 1.5 seconds. Copying another restarts it. Kept alive, so closing
 * the panel meanwhile doesn't leave it marked.
 */
export const showTailscaleCopied = Atom.fn(
  Effect.fn("showTailscaleCopied")(function* (address: string, get: Atom.FnContext) {
    get.set(copiedTailscaleAddress, address);
    yield* Effect.sleep(COPIED_FEEDBACK_MS);
    get.set(copiedTailscaleAddress, null);
  }),
).pipe(Atom.keepAlive);

/** Brings Tailscale up or down. */
export const setTailscaleRunning = shellRuntime.fn(
  Effect.fn("setTailscaleRunning")(function* (running: boolean) {
    const tailscale = yield* Tailscale;
    yield* tailscale.setRunning(running).pipe(Effect.ignore(logFailure));
  }),
);

/** Routes traffic through the exit node with this ID, or through none with null. */
export const setTailscaleExitNode = shellRuntime.fn(
  Effect.fn("setTailscaleExitNode")(function* (nodeId: string | null) {
    const tailscale = yield* Tailscale;
    yield* tailscale.setExitNode(nodeId).pipe(Effect.ignore(logFailure));
  }),
);

/** Keeps the local network reachable while an exit node is in use, or not. */
export const setTailscaleAllowLanAccess = shellRuntime.fn(
  Effect.fn("setTailscaleAllowLanAccess")(function* (allow: boolean) {
    const tailscale = yield* Tailscale;
    yield* tailscale.setAllowLanAccess(allow).pipe(Effect.ignore(logFailure));
  }),
);

/** Switches to another logged-in Tailscale account. */
export const switchTailscaleProfile = shellRuntime.fn(
  Effect.fn("switchTailscaleProfile")(function* (profileId: string) {
    const tailscale = yield* Tailscale;
    yield* tailscale.switchProfile(profileId).pipe(Effect.ignore(logFailure));
  }),
);
