import { expect, test } from "vitest";
import { settingsJsonSchema } from "./schema.ts";

// Effect leaves out a pattern whose RegExp has flags JSON Schema can't express, like `i`.
test("generates a JSON Schema that checks hex colors", () => {
  expect(JSON.stringify(settingsJsonSchema())).toContain(
    '"pattern":"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$"',
  );
});
