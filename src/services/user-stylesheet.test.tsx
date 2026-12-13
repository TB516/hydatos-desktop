import type * as Gtk from "@gtkx/gi/gtk";
import { render, screen, waitFor } from "@gtkx/testing";
import { DateTime, Effect, Fiber } from "effect";
import assert from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { MonthCalendar } from "../ui/bar/clock/month-calendar.tsx";
import { watchStylesheet } from "./user-stylesheet.ts";

let directory: string | undefined;

afterEach(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true });
  }
});

function colorOf(widget: Gtk.Widget) {
  const color = widget.getColor();
  return [color.red, color.green, color.blue].map((channel) => Math.round(channel * 255));
}

test("applies theme variables from the user stylesheet, and again when it changes", async () => {
  directory = await mkdtemp(join(tmpdir(), "hydatos-style-"));
  const path = join(directory, "style.css");
  await render(
    <MonthCalendar
      today={DateTime.makeUnsafe({ year: 2026, month: 11, day: 20 })}
      view="days"
      shownMonth={DateTime.makeUnsafe({ year: 2026, month: 11, day: 1 })}
      onShow={() => {}}
    />,
  );
  // The weekday headings use the dimmed text color.
  const [heading] = screen.getAllByText("M");
  assert(heading);
  expect(colorOf(heading)).toEqual([0x9b, 0x9b, 0x9d]);

  const watching = Effect.runFork(watchStylesheet(path));

  await writeFile(path, ":root { --hydatos-dim-fg: #ff0000; }");
  await waitFor(() => expect(colorOf(heading)).toEqual([255, 0, 0]));

  await writeFile(path, ":root { --hydatos-dim-fg: #00ff00; }");
  await waitFor(() => expect(colorOf(heading)).toEqual([0, 255, 0]));

  await Effect.runPromise(Fiber.interrupt(watching));
  await waitFor(() => expect(colorOf(heading)).toEqual([0x9b, 0x9b, 0x9d]));
});

test("loads the stylesheet when its parent folder is created later, and recovers if removed", async () => {
  directory = await mkdtemp(join(tmpdir(), "hydatos-style-"));
  const parent = join(directory, "config", "hydatos-shell");
  const path = join(parent, "style.css");
  await render(
    <MonthCalendar
      today={DateTime.makeUnsafe({ year: 2026, month: 11, day: 20 })}
      view="days"
      shownMonth={DateTime.makeUnsafe({ year: 2026, month: 11, day: 1 })}
      onShow={() => {}}
    />,
  );
  const [heading] = screen.getAllByText("M");
  assert(heading);
  expect(colorOf(heading)).toEqual([0x9b, 0x9b, 0x9d]);

  const watching = Effect.runFork(watchStylesheet(path));

  await mkdir(parent, { recursive: true });
  await writeFile(path, ":root { --hydatos-dim-fg: #0000ff; }");
  await waitFor(() => expect(colorOf(heading)).toEqual([0, 0, 255]));

  await rm(parent, { recursive: true });
  await waitFor(() => expect(colorOf(heading)).toEqual([0x9b, 0x9b, 0x9d]));

  await mkdir(parent, { recursive: true });
  await writeFile(path, ":root { --hydatos-dim-fg: #ff00ff; }");
  await waitFor(() => expect(colorOf(heading)).toEqual([255, 0, 255]));

  await Effect.runPromise(Fiber.interrupt(watching));
});
