import cloudflare from "@cloudflare/oxlint-config";
import { antipattern, correctness } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "oxlint";

// Cloudflare's strict TypeScript rules and Effect's correctness and anti-pattern rules, run with
// type information. `pnpm check` passes `--type-check` so the CLI reports TypeScript errors too
// without making Zed's oxlint LSP duplicate them alongside typescript-ls.
export default defineConfig({
  extends: [cloudflare, correctness, antipattern],
  env: cloudflare.env,
  ignorePatterns: cloudflare.ignorePatterns,
  options: {
    typeAware: true,
    denyWarnings: true,
    reportUnusedDisableDirectives: "error",
  },
  rules: {
    curly: ["error", "multi-line"],
    "no-nested-ternary": "error",
    "max-depth": ["warn", 3],
    "typescript/no-explicit-any": "error",
    "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
    "effecttsgo/missing-concurrency-option": "error",
    "effecttsgo/strict-boolean-expressions": "error",
    "no-restricted-properties": [
      "error",
      {
        object: "Effect",
        property: "catchDefect",
        message: "Use Effect.try, or callDBus's read, so a failure stays a typed error.",
      },
      {
        object: "Gio",
        property: "busGetSync",
        message: "Use getSystemBus or getSessionBus from services/dbus/client.ts.",
      },
    ],

    // GTKX's bindings are namespaces, like Effect's modules, and GTK widgets need instanceof.
    "import/no-namespace": "off",
    "@nkzw/no-instanceof": "off",
    // It takes Effect's `.pipe(Effect.catch(...))` for a promise chain.
    "unicorn/prefer-top-level-await": "off",
    // Helpers inside Effect.gen read best beside the code that uses them.
    "unicorn/consistent-function-scoping": "off",
    // Effect v4 keeps its CLI and reactivity modules under "unstable", which the shell uses.
    "effecttsgo/unstable-api-usage": "off",
    // Effect's `Service.use` and `useSync` aren't React hooks; the UI keeps the rule below.
    "react/rules-of-hooks": "off",
  },
  overrides: [
    {
      files: ["src/ui/**"],
      rules: { "react/rules-of-hooks": "error" },
    },
    {
      // Tests provide stand-in services where they run, harness components hand their setters out
      // to the test, and a test's steps run in the order they're written.
      files: ["**/*.test.{ts,tsx}", "tests/**"],
      rules: {
        "effecttsgo/strict-effect-provide": "off",
        "react/globals": "off",
        "effecttsgo/missing-concurrency-option": "off",
      },
    },
  ],
});
