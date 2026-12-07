// Just enough of the Wayland wire format for small clients like the idle monitor: requests with
// `uint`, `new_id`, `object` and `string` arguments, and framing for the events that come back.
// https://wayland.freedesktop.org/docs/html/ch04.html#sect-Protocol-Wire-Format

import { endianness } from "node:os";

// Wayland uses the host's byte order, since both ends always share a machine.
const littleEndian = endianness() === "LE";
const HEADER_SIZE = 8;

/** One message: the object it's for, its opcode, and its argument bytes. */
export type WaylandMessage = {
  readonly objectId: number;
  readonly opcode: number;
  readonly args: Uint8Array;
};

/** A request argument: a number for `uint`, `new_id` and `object`, a string for `string`. */
export type WaylandArg = number | string;

/** Encodes one request for `objectId` with its opcode and arguments. */
export function encodeMessage(
  objectId: number,
  opcode: number,
  args: ReadonlyArray<WaylandArg>,
): Uint8Array {
  const encoder = new TextEncoder();
  const encodedArgs = args.map((arg) => (typeof arg === "number" ? arg : encoder.encode(arg)));
  let size = HEADER_SIZE;

  for (const arg of encodedArgs) {
    size += typeof arg === "number" ? 4 : 4 + padded(arg.length + 1);
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, objectId, littleEndian);
  view.setUint32(4, (size << 16) | opcode, littleEndian);

  let offset = HEADER_SIZE;

  for (const arg of encodedArgs) {
    if (typeof arg === "number") {
      view.setUint32(offset, arg, littleEndian);
      offset += 4;
      continue;
    }

    // Strings carry their length including the NUL terminator, then pad to 4 bytes.
    view.setUint32(offset, arg.length + 1, littleEndian);
    bytes.set(arg, offset + 4);
    offset += 4 + padded(arg.length + 1);
  }

  return bytes;
}

/**
 * Returns a function that takes each chunk read from the socket and returns the messages it
 * completes, or `null` if a header declares a size smaller than the 8-byte header. A read can
 * end partway through a message or hold several, so leftover bytes wait for the next chunk.
 */
export function makeMessageFramer(): (chunk: Uint8Array) => ReadonlyArray<WaylandMessage> | null {
  let buffered = new Uint8Array(0);

  return (chunk) => {
    const bytes = new Uint8Array(buffered.length + chunk.length);
    bytes.set(buffered);
    bytes.set(chunk, buffered.length);

    const view = new DataView(bytes.buffer);
    const messages: Array<WaylandMessage> = [];
    let offset = 0;

    while (bytes.length - offset >= HEADER_SIZE) {
      const sizeAndOpcode = view.getUint32(offset + 4, littleEndian);
      const size = sizeAndOpcode >>> 16;

      if (size < HEADER_SIZE) {
        return null;
      }

      if (bytes.length - offset < size) {
        break;
      }

      messages.push({
        objectId: view.getUint32(offset, littleEndian),
        opcode: sizeAndOpcode & 0xff_ff,
        args: bytes.slice(offset + HEADER_SIZE, offset + size),
      });
      offset += size;
    }

    buffered = bytes.slice(offset);
    return messages;
  };
}

/** Reads a message's arguments in order. */
export function readArgs(args: Uint8Array) {
  const view = new DataView(args.buffer, args.byteOffset, args.byteLength);
  let offset = 0;

  const uint = () => {
    const value = view.getUint32(offset, littleEndian);
    offset += 4;
    return value;
  };

  const string = () => {
    const length = uint();

    if (length === 0) {
      return "";
    }

    const text = new TextDecoder().decode(args.subarray(offset, offset + length - 1));
    offset += padded(length);
    return text;
  };

  return { uint, string };
}

function padded(length: number): number {
  return Math.ceil(length / 4) * 4;
}
