# Development

How `hydatos-shell` is put together, the platform gotchas behind its less obvious code, and how it's built, shipped and tested. Read this before your first change.

Other docs:

- [AGENTS.md](../AGENTS.md): the short list of commands and rules every change follows.
- [design.md](design.md): how the shell should feel, its principles and the decisions behind them.
- [roadmap.md](roadmap.md): what's planned next.

## Orientation

The shell is TypeScript on Node 26, with GTKX 2.0 (React on GTK4, libadwaita and gtk4-layer-shell), Effect 4 and `@effect/atom-react`. `src/index.tsx` is one `effect/cli` program: with no subcommand it starts the shell, `greeter` starts the greetd login screen, and the rest (`lock`, `volume`, `media`…) are small CLI commands.

### Code layout

Dependencies only point one way: `src/ui/` → `src/state/` → `src/services/`.

- **`src/services/`**: Effect services for everything outside the process: D-Bus daemons, PipeWire, NetworkManager, Wayland protocols, files. Direct D-Bus calls go through `src/services/dbus/client.ts`, and the objects the shell exports (notifications, tray watcher, polkit agent) through `server.ts`.
- **`src/state/`**: atoms over those services. `runtime.ts` builds the one shared `Atom.runtime`, and `greeter.ts` builds the greeter's smaller one.
- **`src/ui/`**: GTKX components, one folder per surface (bar, launcher, lock screen, greeter…), plus shared pieces in `components/` and timings in `motion.ts`.
- **`src/cli/`**: the CLI subcommands. They never load GTK: each calls one of the running shell's `GApplication` actions over D-Bus (`org.gtk.Actions`, through `ShellActions`) and exits.
- **`native/hydatos-shell-pam/`**: the Rust helper the lock screen runs to check passwords (see [PAM helper](#pam-helper)).
- **`packaging/`**: the launcher script and systemd user unit the OS installs.
- **`scripts/`**: builds for the test sway, the PAM helper and the settings JSON Schema.
- **`tests/`**: shell-level tests and the fixtures every UI test shares.

The GIR libraries GTKX doesn't ship (`Gtk4SessionLock-1.0`, `NM-1.0`, `Wp-0.5`, `Polkit-1.0`, `PolkitAgent-1.0`, `UPowerGlib-1.0` and others, listed in `gtkx.config.ts`) are generated from the system's GIR files by `gtkx codegen`, which `pnpm check` runs.

This is a single package. It becomes a pnpm workspace once `hydatos-settings` starts.

### Running, testing and building

Tools come from `mise` (`mise install`), then `pnpm install`.

- `pnpm dev --headless` runs the shell on a private headless display. Plain `pnpm dev` attaches it to your live session.
- `pnpm check` runs codegen, type-aware lint, formatting checks and the Rust checks.
- `pnpm test` builds the test sway and PAM helper on first run, then runs Vitest (see [Testing](#testing)).
- `pnpm build` bundles to `dist/`, with the PAM helper and `settings.schema.json`.

## Patterns that hold everywhere

- **One runtime, optional everything.** Every service shares one `Atom.runtime`, kept alive in `src/state/runtime.ts`. Optional services connect on first use and report `available: false` (or `null`) when their daemon or hardware is missing, so one missing dependency never takes the shell down.
- **D-Bus never auto-starts services.** `callDBus` passes `NO_AUTO_START`, so an optional daemon that isn't running reads as unavailable instead of being activated. `Polkit` is the exception: `polkitd` is bus-activated on demand, so it calls `startDBusService` before registering the agent.
- **Signals only tick.** GObject and D-Bus signal handlers push an empty tick into a `sliding(1)` `Stream.callback`, and the stream yields (`Effect.yieldNow`) before reading state or touching native objects. That coalesces bursts of signals and keeps the shell from re-entering a GObject signal while it's still being emitted.
- **Logging goes to the journal.** One global logger writes logfmt to stderr with a syslog `<N>` prefix, so `journalctl --user -u hydatos-shell -p err` filters by level.

### Effect vs GLib

1. **Time is always Effect** (`Clock`, `Schedule`, `Effect.sleep`), never `GLib.timeout_add`, so `TestClock` and fake timers control it.
2. **I/O defaults to Effect's platform services** (`FileSystem`, `ChildProcess`, `Path`, `Socket`) over `node:*` or GLib. GLib/GIO is for desktop and GTK objects: XDG dirs, D-Bus, `.desktop` apps, monitors, CSS providers. The rare `node:*` exception is for something Effect doesn't expose, like the launcher's raw `/dev/null` file descriptors.
3. **Don't bounce across the boundary.** Once data goes straight into a GTK or GLib API (like `Gtk.CssProvider` watching `style.css`), keep that whole job in GLib.
4. **Long-lived child processes** started with Effect's `ChildProcess` need `detached: false` and `handle.unref`, or Effect kills the child's process group when the shell exits or the fiber is interrupted.

## Service gotchas

### Audio and privacy (`src/services/audio/`)

- **WirePlumber plugins have no GIR bindings.** Their actions are runtime signals, called through `GObject.signalEmitv` and `GObject.signalConnectClosure`. Volumes use `mixer-api`'s cubic scale, matching `wpctl` and GNOME.
- **Yield before teardown.** Effect resumes a fiber synchronously inside the GObject signal that woke it. Freeing a WirePlumber object, calling back into a plugin or disconnecting a handler from there crashes the process, so always `Effect.yieldNow` first.
- **Changes run one at a time.** Volume and default-device changes are serialized and each waits (up to 1s) for WirePlumber's `changed` signal, so holding a volume key never steps from a stale value.
- **Reconnects on PipeWire restart.** When `Wp.Core` disconnects, `Audio` closes its dead connection scope, reports `available: false`, and reconnects with exponential backoff (500ms to 10s) so restarting PipeWire or WirePlumber restores volume controls and privacy indicators without restarting the shell.
- **Privacy detection** reads PipeWire's graph for running input streams linked to a microphone, a camera (a video source with a hardware device) or a screencast (a video source without one), and ignores idle streams, level meters and speaker monitors.

### Other services

- **Bluetooth (`src/services/bluetooth.ts`):** Only `PropertiesChanged` for the shown fields (`Paired`, `Connected`, `Alias`, `Name`, `Icon`) triggers a re-read, which ignores the RSSI and advertising chatter of a scan.
- **Settings (`src/services/settings/`):** The JSON Schema for `settings.jsonc` is generated from the Effect Schema (`scripts/generate-schema.ts`), never written by hand. The settings file is watched through its parent directory (or the nearest existing ancestor) because editors save by atomic rename, with a 50ms debounce over multi-step saves.
- **Tailscale (`src/services/tailscale.ts`):** Talks HTTP to `tailscaled`'s LocalAPI over its Unix socket. IPN bus messages only tick, and the state is re-read from `status`, `prefs` and `profiles/`, so the shell never parses netmaps. Changes go through `PATCH prefs` with `MaskedPrefs` and `POST profiles/<id>`.
- **Wayland protocols (`src/services/wayland-wire.ts`, `idle-monitor.ts`):** Protocols GTK doesn't expose (`ext-idle-notify-v1`) run over Effect's `Socket` on `$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY`.

### Session lock

Files: `src/services/session-lock.ts`, `src/state/lock-screen.ts`, `src/ui/lock-screen/`.

**One controller.** `SessionLock` is the only code that talks to `gtk4-session-lock`. A single fiber takes lock and unlock requests off a queue, one at a time in arrival order, so there are no flags to keep in step. A lock while locked does nothing, and an unlock while unlocked returns straight away. An unlock queued behind a pending lock waits for the compositor's answer, and does nothing if the lock is refused. A lock cancels any unlock requested before it, so the session never briefly unlocks in between.

**A fresh `Instance` per lock.** Each lock gets its own library instance, dropped when that lock ends. The library's `failed` state is sticky, so reusing an instance would let one refused lock break every later one.

**Windows belong to the lock, not the UI.** The instance's `monitor` handler creates that monitor's bare `Gtk.Window` (with `.hydatos-lock-window`, styled dark so a surface never shows the compositor's fallback red before content arrives), assigns it with `assignWindowToMonitor` right there, and publishes it in the state. The library destroys the window when the monitor goes or the lock ends, and a returning monitor is a new `Gdk.Monitor` with a new window. Since nothing else assigns windows, an output can never get a second lock surface. That protocol error is what crashed v0.1.10 when a reconnected monitor's window remounted. The lock screen never creates or destroys lock windows: it portals its content into them with `createPortal`, keyed by ID, so a React remount only refills the same window. Unmounting a portal after the library has destroyed its window is safe.

**Left locked stays locked.** `SessionLock` sets logind's `LockedHint` alongside asking the compositor to lock, and clears it once fully unlocked or refused (each call waits at most 1s on logind). Stopping the shell only disconnects handlers and never calls `unlock()`. On startup, `logindLockWatcher` locks straight away if the hint is still set, so a restarted shell picks the lock back up.

**Wait to lock before sleep.** While `logindLockWatcher` runs, `Logind` holds a `sleep` `delay` inhibitor lock from systemd-logind (`Inhibit`). On `PrepareForSleep(true)`, it waits for `SessionLock.lockAndWait` to confirm (or refuse) the lock, up to 3s, before closing the inhibitor file descriptor so the system doesn't suspend before the lock surface is latched. It re-acquires the delay lock on `PrepareForSleep(false)` and on logind restarts, and drops it if the lock screen module is turned off.

**Unlocking fades first.** A right password sets `lockUnlocking` rather than unlocking. Every monitor fades out over 200ms, then `finishUnlock` releases the lock, straight away with animations off or no monitors, and after `LOCK_FADE_LIMIT_MS` (1s) at the latest, so a stuck animation can't keep the session locked. The lock screen fades the content it portals in, not the window, so the lock surface itself stays opaque.

**Released windows must be collectable.** `gtk4-session-lock` 1.3 keeps every window it released (on unlock, or when its monitor goes) in its surface list until the window is finalized, which waits on JavaScript's garbage collector. Until then, each new lock surface logs a harmless `gtk_native_get_surface: assertion 'GTK_IS_NATIVE (self)' failed` critical. Anything still holding a window keeps that critical coming on every later lock. A connected GTKX handler holds whatever its closure holds for as long as its object lives, so the lock disconnects each monitor's `invalidate` handler as soon as it fires. React still holds the last lock's state until it renders the next one.

**Logging.** At info, each lock's start with what asked for it (`LockTrigger`: idle, logind, left locked, shortcut or CLI, Quick Settings) and each unlock. At warning, a refused lock, the compositor ending a lock by itself (which leaves the session unlocked without a password), locking again at startup and `LockedHint` failures. Everything else is debug.

### Greeter

Files: `src/services/greeter/`, `src/state/greeter.ts`, `src/ui/greeter/`.

- **Its own runtime.** `greeterRuntime` builds only greetd, users, sessions, the last session, settings, time zone, logind and monitors, so none of the session daemons (notifications, tray, MPRIS, idle, polkit, session lock) start at the login screen. `src/ui/greeter/` only uses atoms from `state/greeter.ts` (plus runtime-free ones like `state/wallpaper.ts`). One `shellRuntime` atom would build the whole shell layer.
- **One greetd connection.** greetd drops a login in progress when its connection closes, so `Greetd` keeps one connection open (an `RcRef` that never idles out) and sends one request at a time. A failed or interrupted request drops it, so the next one reconnects.

## GTKX and UI gotchas

- **Overlays and dialogs.** `OverlayWindow` handles Escape on key release, so the release never leaks to the window underneath. Its `interactive` flag lets a child with its own close animation (the launcher's roll-up) hand back keyboard focus and clicks while it finishes. `DialogWindow` shares modal chrome across the polkit, power and Wi-Fi dialogs.
- **Lazy dropdowns.** `BarDropdown` mounts its contents on the first open and keeps them, which keeps every menu and panel off the startup path. GTK picks a popover's focus before that first mount commits, so `BarDropdown` sets focus itself afterwards.
- **Fades are `Adw.TimedAnimation`s on `opacity`.** Desktop fade-ins (`useDesktopFadeIn`), the lock screen and the greeter's fade-out all animate widget opacity. They finish straight away when `gtk-enable-animations` is off or the widget is unmapped (which UI tests rely on), tests can read the result with `getOpacity()`, and a window hidden at `opacity: 0` never flashes before its first frame. Make them with the constructor and prefer property targets to callbacks, or they leak (see AGENTS.md). `FadeRevealer` with `useLastShown` gives overlays, dialogs and the OSD the same fade-out-then-unmount plumbing, and shared timings live in `src/ui/motion.ts`.
- **Disabled buttons break popovers.** A disabled GTK button ejects keyboard focus from its popover, which breaks Escape. Controls like Clear, Today and unavailable media buttons stay sensitive and toggle `focusable` and `canTarget` instead.
- **No natural-height scrolling in Quick Settings.** A `GtkScrolledWindow` with `propagateNaturalHeight` inside the Quick Settings popover closes it when its drawer opens, so scrolling lists there keep a fixed height.
- **Ellipsized labels still ask for their full width**, even in closed revealers, which would widen Quick Settings and the clock column. Long labels use `FittedLabel`.
- **Sliders** only react to `change-value` (user input) and hold the dragged value while an async write is in flight, so stale system events don't pull the thumb back.
- **Bundled icons.** Custom icons are imported with GTKX's `?icon` query (like `./tailscale-symbolic.svg?icon`), which bundles them into `dist/gtkx.gresource` under the app's resource path, where GTK's icon theme finds them. A `-symbolic` name makes GTK recolor the icon with the text color.
- **Notifications and wallpapers.** Notification body markup is rebuilt by `toSafeMarkup`, never trusted as raw Pango markup. Wallpapers decode with `GdkPixbuf.Pixbuf.newFromStreamAsync` (on GIO's worker threads, cancelled when the atom is dropped) into a `Gdk.MemoryTexture`, because `Gdk.Texture.newFromFilename` blocks the main thread. Decoded textures are shared by path, and `WallpaperSurface` crossfades only once the new image has loaded. Glycin (`Gly-2`) would be GTK's recommended loader, but it needs its sandboxed loaders and `bwrap` at runtime and its GIR files in CI.
- **One active monitor.** The lock screen and greeter show their interactive content on one monitor at a time (`useActiveMonitor` and `monitorActivationControllers` in `src/ui/components/active-monitor.tsx`). State that must survive moving to another monitor (lock mode, the typed password or greeter response) lives in atoms, not widgets.

## Build, packaging and release

- **Lint and type-check.** `oxlint.config.ts` combines `@cloudflare/oxlint-config` with `@effect/tsgo`'s `recommended`, `correctness` and `antipattern` presets, type-aware through `oxlint-tsgolint`. `pnpm check` adds `--type-check` on the command line, so TypeScript errors come out in the same pass without Zed's oxlint LSP duplicating `typescript-ls`. Unused `oxlint-disable` directives fail the check.
- **Launcher script (`packaging/hydatos-shell`).** Installed as `/usr/bin/hydatos-shell`. It runs `/usr/lib/hydatos-shell/bundle.mjs` (or `$HYDATOS_SHELL_DIR`, like `./dist`) with the `node` beside the bundle, which the OS links to its private Node, falling back to `node` on `PATH`. For the shell and `greeter` only, it preloads `libgtk4-layer-shell.so.0`, which has to load before `libwayland-client`. It also points `NODE_COMPILE_CACHE` at `$XDG_CACHE_HOME/hydatos-shell` when unset, so later starts reuse compiled bytecode. At startup, `src/index.tsx` removes only its own `libgtk4-layer-shell.so.0` entry from `LD_PRELOAD`, and clears `NODE_COMPILE_CACHE` only when the launcher set it (marked by `HYDATOS_OWNED_COMPILE_CACHE`), so launched apps don't inherit them.
- **systemd unit (`packaging/hydatos-shell.service`).** Tied to `graphical-session.target`, with `SuccessExitStatus=130` because that's Effect's exit code for a normal stop.
- **Releases** are `v0.x` git tags. The OS repo's `hydatos-shell` BuildStream element builds a tag offline with its local `pnpm` source plugin against the image's GIR files, vendors the PAM helper's crates from `native/hydatos-shell-pam/Cargo.lock` with a `cargo2` source, and runs `pnpm build`.
- **CI (`.github/workflows/ci.yml`)** runs `pnpm check`, `pnpm test` and `pnpm build` in a Fedora 45 container, which has the system libraries and GIR files closest to the Hydatos image. It caches the test sway, the PAM helper's Cargo build and the pnpm store.

### PAM helper

`native/hydatos-shell-pam/` is a small Rust binary (`#![forbid(unsafe_code)]`, `pam-client2` and `zeroize`). It takes the username as its argument and the password on stdin with no trailing newline, and exits:

- `0` when PAM accepts the password;
- `1` for a wrong password (PAM's `AUTH_ERR`, `CRED_INSUFFICIENT` or `MAXTRIES`);
- `2` for anything else (no PAM service, a module asking something it can't answer, an expired or locked account), with PAM's reason on stderr.

The shell refuses the unlock either way, logging exit `1` at debug and exit `2` at warning. The helper answers only the first PAM prompt, so modules that re-prompt (like `pam_systemd_home`) can't replay a wrong password into a lockout. It accepts expired passwords, since changing one isn't the lock screen's job and the session must never stay locked. It uses the first of `hydatos-shell`, `system-auth`, `common-auth` and `login` found in `/etc/pam.d` or `/usr/lib/pam.d`.

`scripts/build-pam-helper.ts` builds into `.cache/pam/target` and copies the binary to `.cache/pam/` (where `HYDATOS_SHELL_PAM_HELPER` in `mise.toml` points) or, during `pnpm build`, to `dist/`. To try it by hand: `printf '%s' 'password' | .cache/pam/hydatos-shell-pam "$USER"; echo $?`.

## Testing

Vitest runs two projects, both with `TZ=UTC` and `LC_ALL=en_US.UTF-8`:

- **`logic`** (`src/**/*.test.ts`) runs on plain Node. It can import `@gtkx/gi/gdk` and `@gtkx/gi/gio`, but never `@gtkx/gi/gtk` or `@gtkx/gi/adw`, which open a display on import.
- **`ui`** (`src/**/*.test.tsx`, `tests/**/*.test.ts`) runs under `@gtkx/cli/vitest-plugin`: each worker gets its own headless sway, private D-Bus, virtual seat and in-memory GSettings, with `libgtk4-layer-shell` preloaded and `--expose-gc` for the leak tests. `XDG_STATE_HOME` points at a temp folder so tests never touch your real state files.

### Test compositor

`scripts/build-sway.ts` builds a pinned, minimal, statically linked sway and wlroots (`sway 1.12`, `wlroots 0.20.2`) into `.cache/sway/`, which `mise.toml` puts on `PATH`. Building it means every machine and CI run tests against the same compositor, whatever the distro packages. To update, bump `swayVersion` and `wlrootsVersion` at the top of the script to matching tags.

### Fixtures and stand-ins

The rule is private real dependencies where possible, and a documented stand-in where not.

- **Effect tests** use `it.effect` (`TestClock`) or `it.live` (real time). Both close their scopes on timeout through Vitest's abort signal. Logic and component tests build a fresh `AtomRegistry` or `RegistryProvider`.
- **Private PipeWire.** `Audio` tests start their own PipeWire and WirePlumber under `/tmp` (`tests/fixtures/pipewire.ts`), keeping Unix socket paths under the 108-byte limit.
- **Private D-Bus.** `Notifications` tests run their own `dbus-daemon` (`ownBus` in `tests/fixtures/dbus.ts`), because the GTKX plugin already owns `org.freedesktop.Notifications` on the worker bus.
- **Stand-in D-Bus daemons.** `Bluetooth`, `PowerProfiles`, `KeyboardBacklight`, `Tray`, `Media` and `SystemUpdate` take a test bus through `layerOn`, `UserAccounts` through `layerAt`, and logind's functions take one directly. They run against small fakes in `tests/fixtures/` (AccountsService, `systemd-homed`, BlueZ, logind…) on the `ui` project's private bus.
- **Stand-in greetd.** `tests/fixtures/greetd.ts` speaks greetd's real framing and messages on a private socket under `/tmp`, with a password per user standing in for PAM, since the real greetd runs as root and starts sessions. Greeter UI tests pair it with the real users (a temp passwd file) and sessions (a temp folder of desktop entries) services.
- **Stand-in tailscaled.** `tests/fixtures/tailscale.ts` serves the LocalAPI endpoints the shell uses, with their real JSON field names, on a private socket under `/tmp`: it applies prefs patches and profile switches to a made-up tailnet and streams IPN bus messages. `Tailscale.layerAt(socketPath)` points the real service at it, and Quick Settings' other tests point it at a missing socket so nothing reaches your own tailscaled.

### Session lock and shell tests

- **Real session locks.** `src/services/session-lock.test.tsx` and the lock screen's startup, remount, monitor hotplug and reconnect tests lock the worker sway through `ext-session-lock-v1` for real, and always unlock before the next test. A protocol error there disconnects the worker and fails the file. `failOnGtkCriticals` (`tests/fixtures/gtk-criticals.ts`) fails these tests on any GTK, GDK or `gtk4-session-lock` critical other than the known stale-window one, and `waitForCollected` (`tests/fixtures/gc.ts`) checks a released lock window really is garbage-collected.
- **Shell tests (`tests/shell.test.ts`)** build to `.cache/shell-build` and run the real shell against the worker sway, with empty `XDG_CONFIG_HOME` and `XDG_CONFIG_DIRS` and the worker's private bus as its system bus, so it never reaches your logind. They test monitor hotplug through sway's IPC socket.

### What stays manual

Real NetworkManager and UPower hardware state, camera and screencast PipeWire nodes, real PAM unlocks and greetd logins, niri's overview wallpaper backdrop, and long-running memory checks are tested in a VM or on hardware. Automated tests never toggle real host networking, Bluetooth, power profiles or session power.

## Open questions

- Whether niri can run headless, which would let shell tests run against the real compositor instead of sway.
- The shell's memory profile over a full day of live desktop use.
