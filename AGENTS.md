# Hydatos Desktop

Desktop shell (`hydatos-shell`) for Hydatos: TypeScript on Node 26, GTKX 2.0 (React + GTK4/libadwaita/gtk4-layer-shell), Effect 4, `@effect/atom-react`, and a small Rust PAM helper in `native/hydatos-shell-pam/`.

Read [docs/design.md](docs/design.md) for the shell's feel, principles and key decisions, [docs/roadmap.md](docs/roadmap.md) for what's next, [docs/development.md](docs/development.md) for platform/GTKX gotchas and testing details, and `node_modules/effect/AGENTS.md` before writing Effect code.

## Commands

Tools come from `mise` (keep `mise.lock` committed). Versions in `package.json` stay pinned exactly.

- `pnpm check` — codegen, type-aware oxlint (Cloudflare + Effect rules + TypeScript errors), `oxfmt --check`, and Rust `cargo fmt --check` + `clippy -D warnings`. Run after every change.
- `pnpm fix` — auto-fix lint and format (TS + Rust).
- `pnpm test` — build pinned test sway + PAM helper if needed, then run Vitest (`logic` + `ui`).
- `pnpm build` — bundle to `dist/`, build PAM helper, and generate `dist/settings.schema.json`.
- `pnpm dev --headless` — run the shell on a private headless display (`pnpm dev` attaches to your live desktop session).

## Architecture

One-way dependencies: `src/ui/` → `src/state/` → `src/services/`. Import files directly; no barrel `index.ts` files.

- **`src/services/`** — Effect services, layers, D-Bus, GIR bindings, and OS watchers. No React or Atoms.
- **`src/state/`** — `runtime.ts` (one shared `Atom.runtime` kept alive) and top-level Atoms/actions. No React or GTK widgets.
- **`src/ui/`** — GTKX components (`shell.tsx`, `theme.ts`, `components/`, one folder per surface). Read/trigger atoms from `state/`; never import `services/` directly.
- **`src/cli/`** — `effect/cli` subcommands. Must never import GTK (uses `ShellActions` over D-Bus).
- **`native/hydatos-shell-pam/`** — Rust PAM helper (`#![forbid(unsafe_code)]`, zeroized buffers, committed `Cargo.lock`).

## Key Rules

- **Standard protocols only.** No compositor-specific IPC or fallbacks (niri, sway, Hyprland). Missing system services/hardware hide their UI cleanly.
- **Optional services never fail startup.** One shared runtime backs every atom; a missing daemon must resolve to `available: false` (or `null`), never fail layer construction.
- **All D-Bus calls go through `src/services/dbus/client.ts`.** `callDBus` never auto-starts services (`NO_AUTO_START`); only services that must be bus-activated (currently `polkitd`) call `startDBusService`. Never call `Gio.busGetSync` outside `connectBus`.
- **Every `Effect.try` / `Effect.tryPromise` names a tagged error** (preserving thrown errors via `cause: Schema.Defect()`). Never use `Effect.catchDefect`.
- **GObject/D-Bus signals only tick.** Push into a sliding-1 `Stream.callback` and yield (`Effect.yieldNow`) before reading state or freeing native objects.
- **Effect vs GLib:** Use Effect `Clock`/`Schedule`/`Effect.sleep` for time and `@effect/platform-node` (`FileSystem`, `ChildProcess`, `Path`, `Socket`) for I/O. Use GLib/GIO only for desktop/GTK boundaries (XDG dirs, D-Bus, `.desktop` apps, monitors, CSS providers).
- **UI signal handlers must not throw** (an uncaught throw in a GTKX signal handler exits the shell). Trigger atom actions or local UI state only.
- **Disconnect handlers on long-lived objects.** A connected GTKX signal handler holds what its closure captures for as long as its object lives. Disconnect handlers you connect by hand to long-lived objects (like a monitor's `invalidate`) once they've done their job.
- **Make animations with the constructor** (`new Adw.TimedAnimation({ widget, … })`), never `Adw.TimedAnimation.new` or `Adw.SpringAnimation.new`, whose returns libadwaita marks `transfer none`, so GTKX never frees them.
- **Prefer property animation targets.** An `Adw.CallbackAnimationTarget`'s callback stays alive as long as its animation, so if it can reach the animation (through its closure's scope, a ref or a widget's props), neither is ever freed. When a callback is needed, let go of the animation once the component unmounts.
- **Log levels:** Info for rare, meaningful events (like locking and unlocking), Warn for real problems someone should look at, Debug for everything else. Info and above reach the journal by default, so keep them quiet.
- **Public styling API:** `--hydatos-*` CSS variables and `.hydatos-*` classes documented in [README.md](README.md) are user-facing; keep them stable and update `README.md` when adding or changing them.
- **Lint overrides:** Only inline `// oxlint-disable-next-line <rule> -- <reason>` at real boundaries; unused directives fail `pnpm check`.

## Testing

Keep tests in separate files (`*.test.ts` for plain-Node `logic`, `*.test.tsx` and `tests/` for headless-sway `ui`). Do not import `@gtkx/gi/gtk` or `@gtkx/gi/adw` in `.test.ts` files.

- Use `it.effect` (`TestClock`) for Effect tests, or `it.live` when real time is required.
- Prefer private real dependencies (private D-Bus, headless sway, temp files, private PipeWire); document any stand-in.
- Never toggle real host networking, Bluetooth, power profiles, or session power state in tests.
