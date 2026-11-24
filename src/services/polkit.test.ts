import { expect, test } from "vitest";
import {
  activePolkitPrompt,
  emptyPolkitQueue,
  enqueuePolkitPrompt,
  removePolkitPrompt,
  updatePolkitPrompt,
} from "./polkit.ts";

const first = {
  cookie: "cookie-1",
  message: "Authentication is required to run a command as root",
  identities: [{ uid: 1000, name: "thomas" }],
};

const second = {
  cookie: "cookie-2",
  message: "Authentication is required to update firmware",
  identities: [{ uid: 1000, name: "thomas" }],
};

test("queues overlapping polkit requests and advances when the active one finishes", () => {
  let state = enqueuePolkitPrompt(emptyPolkitQueue, first);
  state = enqueuePolkitPrompt(state, second);

  expect(activePolkitPrompt(state)?.cookie).toBe("cookie-1");

  state = updatePolkitPrompt(state, "cookie-1", {
    authenticating: false,
    error: "Sorry, that didn't work.",
  });
  expect(activePolkitPrompt(state)?.error).toBe("Sorry, that didn't work.");

  state = removePolkitPrompt(state, "cookie-1");
  expect(activePolkitPrompt(state)?.cookie).toBe("cookie-2");

  state = removePolkitPrompt(state, "cookie-2");
  expect(activePolkitPrompt(state)).toBeNull();
});

test("removing a queued request leaves the active prompt untouched", () => {
  let state = enqueuePolkitPrompt(emptyPolkitQueue, first);
  state = enqueuePolkitPrompt(state, second);

  state = removePolkitPrompt(state, "cookie-2");
  expect(activePolkitPrompt(state)?.cookie).toBe("cookie-1");
  expect(state.entries).toHaveLength(1);
});
