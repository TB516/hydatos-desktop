import { expect, test } from "vitest";
import { encodeMessage, makeMessageFramer, readArgs } from "./wayland-wire.ts";

test("reassembles events that socket reads split apart or run together", () => {
  // A wl_registry.global event, whose interface name needs padding, then an idled event.
  const global = encodeMessage(2, 0, [7, "ext_idle_notifier_v1", 2]);
  const idled = encodeMessage(6, 0, []);
  const stream = new Uint8Array([...global, ...idled]);
  const frame = makeMessageFramer();

  const reads = [stream.subarray(0, 3), stream.subarray(3, 20), stream.subarray(20)].map(frame);

  expect(reads.map((messages) => messages?.length)).toEqual([0, 0, 2]);

  const [globalEvent, idledEvent] = reads[2] ?? [];
  const args = readArgs(globalEvent?.args ?? new Uint8Array());

  expect([args.uint(), args.string(), args.uint()]).toEqual([7, "ext_idle_notifier_v1", 2]);
  expect(idledEvent).toEqual({ objectId: 6, opcode: 0, args: new Uint8Array() });
});

test("rejects a malformed header shorter than 8 bytes instead of looping", () => {
  const frame = makeMessageFramer();
  expect(frame(new Uint8Array(8))).toBeNull();
});
