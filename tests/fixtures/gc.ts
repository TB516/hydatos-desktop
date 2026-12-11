// Checking that an object is garbage collected, for tests that guard against leaks.

import { waitFor } from "@gtkx/testing";
import { assert, expect } from "vitest";

/**
 * Waits for the target of `ref` to be garbage collected, collecting garbage while it waits. For a
 * GTKX wrapper, that also lets go of the native object. Needs `--expose-gc`, which the `ui` test
 * project passes its workers.
 */
export async function waitForCollected(ref: WeakRef<object>) {
  const { gc } = globalThis;
  assert(gc, "The test worker runs without --expose-gc");

  // Checks a boolean, since a failed attempt's error would otherwise hold on to the target.
  await waitFor(() => {
    gc();
    expect(ref.deref() === undefined, "Still not garbage collected").toBe(true);
  });
}
