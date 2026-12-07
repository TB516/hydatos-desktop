/** An admin identity offered by Polkit for an authentication prompt. */
export type PolkitIdentityOption = {
  readonly uid: number;
  readonly name: string;
};

/** The active Polkit authentication prompt shown by the shell. */
export type PolkitPrompt = {
  readonly cookie: string;
  readonly message: string;
  readonly identities: ReadonlyArray<PolkitIdentityOption>;
  readonly error: string | null;
  readonly authenticating: boolean;
};

/** Pure FIFO queue of Polkit requests, keeping one prompt active at a time. */
export type PolkitQueueState = {
  readonly entries: ReadonlyArray<PolkitPrompt>;
};

/** Empty Polkit request queue. */
export const emptyPolkitQueue: PolkitQueueState = { entries: [] };

/** Returns the active prompt at the front of the queue, or null if empty. */
export function activePolkitPrompt(state: PolkitQueueState): PolkitPrompt | null {
  return state.entries[0] ?? null;
}

/** Appends a new authentication prompt to the queue. */
export function enqueuePolkitPrompt(
  state: PolkitQueueState,
  request: Omit<PolkitPrompt, "error" | "authenticating">,
): PolkitQueueState {
  return {
    entries: [...state.entries, { ...request, error: null, authenticating: false }],
  };
}

/** Marks the active prompt as authenticating or records a retry error. */
export function updatePolkitPrompt(
  state: PolkitQueueState,
  cookie: string,
  patch: { readonly authenticating: boolean; readonly error: string | null },
): PolkitQueueState {
  return {
    entries: state.entries.map((entry) => {
      if (entry.cookie !== cookie) {
        return entry;
      }

      return { ...entry, ...patch };
    }),
  };
}

/** Removes a completed or cancelled prompt from the queue. */
export function removePolkitPrompt(state: PolkitQueueState, cookie: string): PolkitQueueState {
  return {
    entries: state.entries.filter((entry) => entry.cookie !== cookie),
  };
}
