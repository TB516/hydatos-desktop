# Development notes

Non-obvious architecture, platform constraints, build pipeline, and testing setup. For user-facing behavior and scope, see [design.md](design.md). For day-to-day commands and coding rules, see [AGENTS.md](../AGENTS.md).

## Runtime & Dependencies

The shell runs TypeScript on Node 26 with GTKX 2.0 (React + GTK4/libadwaita/gtk4-layer-shell), Effect 4, and `@effect/atom-react`. Versions in `package.json` stay pinned exactly.

- **GIR libraries** (`Wp-0.5`, `NM-1.0`, `UPowerGlib-1.0`, `Polkit-1.0`, `PolkitAgent-1.0`) are generated from the OS image's GIR files (`gtkx codegen`).
- **Direct D-Bus services** (logind, BlueZ, power-profiles-daemon, UPower keyboard backlight, tray, notifications, MPRIS, polkit agent registration) go through `src/services/dbus/client.ts` and `src/services/dbus/server.ts`.
- **Single package** until `hydatos-settings` starts, at which point this repo becomes a pnpm workspace.

## Platform & Service Gotchas

### General

- **Shared runtime & optional services:** Every service shares one `Atom.runtime` kept alive in `src/state/runtime.ts`. Optional services connect lazily on first use and report `available: false` (or `null`) when their daemon or hardware is missing so a missing dependency never fails the runtime.
- **No auto-start on D-Bus:** `callDBus` passes `NO_AUTO_START` so optional daemons read as unavailable rather than being activated. Only `Polkit` explicitly calls `startDBusService` before registering its agent, since `polkitd` is bus-activated on demand.
- **Signals only tick:** GObject/D-Bus signal handlers push an empty tick into a `sliding(1)` `Stream.callback`, and the stream yields (`Effect.yieldNow`) before reading state or mutating native objects. This coalesces signal bursts and avoids re-entering GObject signal emission.
- **Unpacking replies inside `Effect.try`:** `callDBus` runs its `read` callback inside `Effect.tryPromise` so malformed D-Bus replies become `DBusCallFailed` instead of uncaught defects.

### Audio & Privacy (`src/services/audio/`)

- **WirePlumber plugins use runtime action signals** with no GIR bindings, invoked via `GObject.signalEmitv` and `GObject.signalConnectClosure`. Volumes use WirePlumber's cubic scale (`mixer-api`, matching `wpctl` and GNOME).
- **`wp_init` flags:** Only pass `PIPEWIRE | SPA_TYPES`. Enabling WirePlumber's log flags takes over GLib's log handler and aborts if called twice.
- **Yield before teardown:** Effect resumes fibers synchronously inside the GObject signal that woke them. Always `Effect.yieldNow` before freeing WirePlumber objects or calling back into a plugin, or disconnecting inside a signal handler crashes the process.
- **Serialized mutations:** Volume and default-device changes run one at a time and wait (up to 1s) for WirePlumber's `changed` signal so rapid key repeats don't step from a stale value.
- **Privacy detection** inspects PipeWire's graph for running input streams linked to a microphone, camera (video source with a hardware device), or screencast (video source without one), ignoring idle streams, level meters, and speaker monitors.

### System Services

- **NetworkManager (`src/services/network/`):** `NM.Device.filterConnections` is marked unsafe for bindings ([gobject-introspection#305](https://gitlab.gnome.org/GNOME/gobject-introspection/-/issues/305)) and crashes libnm on client teardown; check saved connections one by one with `Device.connectionValid` instead. New personal Wi-Fi joins scope credentials to the user when system-wide saves aren't permitted and forget half-made connections on failure/cancel.
- **Bluetooth (`src/services/bluetooth.ts`):** `PropertiesChanged` only triggers a re-read for shown fields (`Paired`, `Connected`, `Alias`, `Name`, `Icon`) to ignore high-frequency RSSI/advertising chatter during scans.
- **DarkStyle (`src/services/dark-style.ts`):** Opening a missing GSettings schema aborts the process; always look up the schema source first and report unavailable if absent.
- **Logind (`src/services/logind.ts`):** Logout stops `graphical-session.target` on the user systemd bus rather than calling `Session.Terminate` — `Session.Terminate` leaves compositor user units like `niri.service` alive, causing the next login to bounce back to the greeter.
- **Launcher (`src/services/launcher/launcher.ts`):** `launchUrisAsManagerWithFds` passes `/dev/null` for stdin/stdout/stderr (opened via `node:fs` because Effect's `File` doesn't expose raw fds). Without this, close-on-exec stdio leaves launched apps with closed fds 0–2, causing their first socket (e.g. D-Bus) to land on fd 1 and break on stray `printf` output.
- **Settings (`src/services/settings/`):** JSON Schema is generated from the Effect Schema (`scripts/generate-schema.ts`), never hand-written. File watching watches the parent directory (walking up to the nearest existing ancestor when missing) because editors save via atomic rename; 50ms debounce coalesces multi-step saves.
- **Tailscale (`src/services/tailscale.ts`):** Talks HTTP to `tailscaled`'s LocalAPI over its Unix socket with `NodeHttpClient.layerNodeHttpOptions({ socketPath })`. Requests must use the host `local-tailscaled.sock`, or tailscaled answers 403. Bus messages from `watch-ipn-bus` only tick (into a sliding-1 `Stream.callback`) and the state is re-read from `status`, `prefs`, `profiles/` and `profiles/current`, so the shell never parses netmaps. `Stream.retry` reconnects after the bus drops, with its backoff starting over once a message arrives, and the retry schedule's `tap` ticks so the state reads unavailable meanwhile. Changes go through `PATCH prefs` with `MaskedPrefs` (`…Set` flags) and `POST profiles/<id>`.
- **Wayland protocols (`src/services/wayland-wire.ts`, `idle-monitor.ts`):** Protocols GTK doesn't expose (`ext-idle-notify-v1`) run over Effect's `Socket` on `$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY`. `IdleMonitor` uses `get_idle_notification` (respecting media idle inhibitors).

### GTKX, Layer-Shell & UI Rules

- **Keep the app alive:** Call `application.hold()` at startup so disconnecting the last monitor doesn't quit the shell.
- **Layer-shell bar keyboard timing:** Bars stay at `KeyboardMode.NONE` when closed (leaving `ON_DEMAND` causes niri to keep focus on the bar and break Alt+Tab). Because popups only receive keyboard input if their parent bar already allowed it before mapping, a capture-phase press switches the bar to `ON_DEMAND` ahead of the release that opens a dropdown, and drops back to `NONE` after 300ms if no dropdown opened. `BarDropdown` tracks open count via `BarDropdownTracker`.
- **Overlays & dialogs:** `OverlayWindow` handles Escape on key **release** (so the release never leaks to underlying windows) and accepts an `interactive` flag so children with their own close animation (the launcher's 220ms roll-up) can immediately return keyboard focus and clicks while finishing the animation. `DialogWindow` shares modal chrome across Polkit, power, and Wi-Fi dialogs, and `FadeRevealer` with `useLastShown` (`components/fade-revealer.tsx`) gives overlays, dialogs and the OSD the same fade-out-then-unmount plumbing. Shared animation timings live in `src/ui/motion.ts`.
- **Lazy dropdowns:** `BarDropdown` mounts its contents on the first open and keeps them, which keeps every menu and panel off the startup path. GTK picks a popover's focus when it shows, before React commits that first mount, so `BarDropdown` sets focus itself afterwards: menus focus their first control, while panels keep focus on the popover itself so Space or Enter can't accidentally dismiss the newest notification's `×` (Escape still closes and Tab steps into the controls).
- **Fades:** Desktop fade-ins (`useDesktopFadeIn`), the lock screen's fade in and out, and the greeter's fade-out are `Adw.TimedAnimation`s on widget `opacity`, so both finish straight away when `gtk-enable-animations` is off or the widget is unmapped (which UI tests rely on), tests can read the result with `getOpacity()`, and a window hidden at `opacity: 0` from its ref never flashes before its first frame. `DesktopReveal` holds the wallpapers and bars that mount together until all have mapped and loaded, or `revealDeadline` (500ms, Effect time) passes. `WallpaperSurface`'s `instant` skips the stack crossfade while its window is still hidden. The greeter's 200ms ease-in-out fade-out exits on `done`: that fires before GTK draws the last frame, but the one before it is already effectively opaque. The lock screen fades each window's child rather than the window, which `gtk4-session-lock` must still get unrealized, so the lock surface itself stays opaque whatever the compositor draws behind it. A right password sets `lockUnlocking` instead of unlocking: the prompt stays dimmed, every monitor fades out over 200ms, and `finishUnlock` releases the lock once all have finished (straight away with animations off or no monitors).
- **Popover focus retention:** Disabled GTK buttons eject keyboard focus out of popovers and break Escape. Controls like Clear, Today, and unavailable media buttons stay sensitive and toggle `focusable`/`canTarget` instead.
- **Bundled icons:** Custom icons are imported with GTKX's `?icon` query (like `./tailscale-symbolic.svg?icon`), which bundles them into `gtkx.gresource` under the app's resource path, where GTK's icon theme finds them. A `-symbolic` file name makes GTK recolor it with the text color. `gtkx build` writes `dist/gtkx.gresource` beside the bundle, which the OS installs with the rest of `dist/`.
- **Scrolling in popovers:** A `GtkScrolledWindow` with `propagateNaturalHeight` inside the Quick Settings popover closes the popover when its drawer opens, so scrolling lists there keep a fixed height.
- **Fixed panel width:** Ellipsizing GTK labels report their full unwrapped natural width (even inside closed revealers), which widens Quick Settings and the clock column. Long labels use `FittedLabel` (`src/ui/components/fitted-label.tsx`).
- **Sliders:** Only react to `change-value` (user input) and hold the dragged value while an async write is in flight so stale system events don't pull the thumb back.
- **Notifications & wallpapers:** Notification body markup is rebuilt via `toSafeMarkup` (never trusted as raw Pango markup). `WallpaperSurface` shares decoded `Gdk.Texture`s by path via an atom family and crossfades only after the new image loads. Images decode with `GdkPixbuf.Pixbuf.newFromStreamAsync` (on GIO's worker threads, cancelled when the atom is dropped) into a `Gdk.MemoryTexture`, since `Gdk.Texture.newFromFilename` blocks the main thread and `Gdk.Texture.newForPixbuf` is deprecated. Glycin (`Gly-2`) would be GTK's recommended loader, but needs its sandboxed loaders and `bwrap` at runtime and its GIR files in CI.
- **Active monitor:** The lock screen and greeter render their interactive content on one monitor only (`useActiveMonitor` + `monitorActivationControllers` in `src/ui/components/active-monitor.tsx`), so state that must survive the move (lock mode and password, the greeter's typed response) lives in atoms rather than widgets.
- **Logger:** One global syslog-prefixed stderr logger (`Atom.runtime.addGlobalLayer`) so `journalctl --user -u hydatos-shell -p err` filters cleanly.

### Greeter (`src/services/greeter/`, `src/state/greeter.ts`)

- **Own runtime:** `greeterRuntime` builds only greetd, users, sessions, settings, time zone, logind and monitors, so none of the session daemons (notifications, tray, MPRIS, idle, polkit, session lock) start in the greeter. `src/ui/greeter/` must only use atoms from `state/greeter.ts` (plus runtime-free ones like `state/wallpaper.ts`), never `shellRuntime` atoms, or the whole shell layer gets built.
- **One greetd connection:** greetd drops a login in progress when its connection closes, so `Greetd` keeps one connection (an `RcRef` with infinite idle time) and serializes requests; a failed or interrupted request invalidates it so the next one reconnects.
- **argv and exit:** GTKX hands `process.argv` to `GApplication.run`, which would treat `greeter` as a file to open, so `startGreeter` clears the parsed arguments first. greetd only starts the session after the greeter exits, and open GLib sources and file watchers would keep Node alive, so `runMain`'s teardown always calls `process.exit`.

### Effect vs GLib

1. **Time is always Effect** (`Clock`, `Schedule`, `Effect.sleep`), never `GLib.timeout_add`, so `TestClock` and fake timers control it.
2. **Default to Effect's platform services** (`FileSystem`, `ChildProcess`, `Path`, `Socket`) over `node:*` or GLib. Use GLib/GIO only when touching desktop/GTK objects (XDG dirs, D-Bus, `.desktop` apps, monitors, CSS providers).
3. **Don't bounce across boundaries:** Once data goes straight into a GTK/GLib API (e.g. `Gtk.CssProvider` watching `style.css`), keep that job in GLib.
4. **Long-lived child processes** launched via Effect's `ChildProcess` need `detached: false` + `handle.unref` (otherwise Effect terminates the child's process group on exit/interruption).

## Tooling, Packaging & Shipping

- **Lint & type-check:** `oxlint.config.ts` combines `@cloudflare/oxlint-config` with `@effect/tsgo`'s `correctness` and `antipattern` presets, running type-aware via `oxlint-tsgolint`. `pnpm check` passes `--type-check` on the CLI so TypeScript errors are checked in one pass without making Zed's `oxlint` LSP duplicate them alongside `typescript-ls`. Unused `oxlint-disable` directives fail `pnpm check`.
- **Packaging (`packaging/`):**
  - `packaging/hydatos-shell` (`/usr/bin/hydatos-shell`) runs `/usr/lib/hydatos-shell/bundle.mjs` (or `$HYDATOS_SHELL_DIR`) using the image's private Node (`/usr/libexec/hydatos/node`) and sets `LD_PRELOAD=libgtk4-layer-shell.so.0` only when starting the shell or `greeter` (not the other CLI subcommands). `gtk4-layer-shell` must preload before `libwayland-client`. It also sets `NODE_COMPILE_CACHE` to `$XDG_CACHE_HOME/hydatos-shell` when unset, so warm starts reuse V8 bytecode; `src/index.tsx` clears that wrapper-set variable at startup (alongside `LD_PRELOAD`) so launched apps don't inherit it. `gtkx build` already minifies the bundle.
  - `packaging/hydatos-shell.service` ties to `graphical-session.target` and sets `SuccessExitStatus=130` so Effect's normal stop exit code isn't marked failed on logout.
- **BuildStream & releases:** Releases are `0.x` git tags. The OS repo builds `hydatos-shell` offline with its local `pnpm` BuildStream plugin against the image's GIR files, and builds the PAM helper separately as a `cargo` element from `native/hydatos-shell-pam/Cargo.lock`.
- **CI (`.github/workflows/ci.yml`):** Runs `pnpm check`, `pnpm test`, and `pnpm build` in a Fedora 45 container, caching the test sway build, Cargo target dir, and pnpm store.

### PAM Helper (`native/hydatos-shell-pam/`)

A small Rust binary (`#![forbid(unsafe_code)]`, `pam-client2` + `zeroize`) that reads the password from stdin (no trailing newline), takes the username as argv[1], and exits `0` on success or `1` with PAM's reason on stderr. It answers only the first PAM prompt (avoiding `systemd-homed` retry lockouts), allows expired passwords so a session never stays permanently locked, and checks `/etc/pam.d` then `/usr/lib/pam.d` for `hydatos-shell`, `system-auth`, `common-auth`, and `login`.

`scripts/build-pam-helper.ts` builds into `.cache/pam/target` and copies the binary to `.cache/pam/` (pointed to by `HYDATOS_SHELL_PAM_HELPER` in `mise.toml`) or `dist/` during `pnpm build`. Manual check: `printf '%s' 'password' | .cache/pam/hydatos-shell-pam "$USER"; echo $?`.

## Testing

Vitest runs two projects with `TZ=UTC` and `LC_ALL=en_US.UTF-8`:

- **`logic`** (`src/**/*.test.ts`): Plain Node. Can import `@gtkx/gi/gdk` and `@gtkx/gi/gio`, but never `@gtkx/gi/gtk` or `@gtkx/gi/adw` (those open a display on import).
- **`ui`** (`src/**/*.test.tsx`, `tests/`): Runs under `@gtkx/cli/vitest-plugin` with per-worker headless sway, private D-Bus, virtual seat, in-memory GSettings, and `LD_PRELOAD=libgtk4-layer-shell.so.0`.

### Test Compositor (`scripts/build-sway.ts`)

Builds a pinned minimal static sway + wlroots (`sway 1.12` + `wlroots 0.20.2`) into `.cache/sway/` (put on `PATH` via `mise.toml`). To update, bump `swayVersion`/`wlrootsVersion` at the top of `scripts/build-sway.ts` to matching tags.

### Fixtures & Sandbox Boundaries

- **Effect tests:** Use `it.effect` (`TestClock`) or `it.live` (real time). Both close scopes on timeout via Vitest's abort signal. Logic/component tests build a fresh `AtomRegistry` / `RegistryProvider`.
- **Private daemons:** `Audio` spawns private PipeWire + WirePlumber per test under `/tmp` (`tests/fixtures/pipewire.ts`, keeping Unix socket paths under 108 bytes). `Notifications` spawns a private `dbus-daemon` (`ownBus` in `tests/fixtures/dbus.ts`) because `@gtkx/cli/vitest-plugin` owns `org.freedesktop.Notifications` on the worker bus.
- **Stand-in greetd:** `tests/fixtures/greetd.ts` serves greetd's real framing and messages on a private Unix socket under `/tmp`, with a password per user standing in for PAM, since the real greetd runs as root and starts sessions. Greeter UI tests use it with the real users (a temp passwd file) and sessions (a temp folder of desktop entries) services.
- **Stand-in D-Bus daemons:** `UserAccounts` (AccountsService and `systemd-homed`), `Bluetooth`, `PowerProfiles`, `KeyboardBacklight`, `Logind` (`watchSleepInhibited`), `Tray`, and `Media` accept a test bus via `layerOn` and run against minimal D-Bus fixtures in `tests/fixtures/` inside the `ui` project (for its private bus).
- **Stand-in tailscaled:** `tests/fixtures/tailscale.ts` serves the LocalAPI endpoints the shell uses, with their real JSON field names, on a private Unix socket under `/tmp`, applies prefs patches and profile switches to a made-up tailnet, and streams IPN bus messages. `Tailscale.layerAt(socketPath)` points the real service at it, in both `logic` and `ui` tests, and Quick Settings' other tests point it at a missing socket so it never reaches the machine's own tailscaled.
- **What stays manual (VM / hardware):** Real NetworkManager/UPower hardware state, camera/screencast PipeWire nodes, real PAM unlocks and greetd logins, niri overview wallpaper backdrop, and long-running memory checks. Never toggle real host networking, Bluetooth, power profiles, or session power from automated tests.
- **Shell tests (`tests/shell.test.ts`):** Build to `.cache/shell-build`, run the real shell against worker sway with empty `XDG_CONFIG_HOME`/`XDG_CONFIG_DIRS`, and test monitor hotplug via sway IPC (`sway-ipc.*.sock` in `$XDG_RUNTIME_DIR`).

## Open Questions

- Whether niri can run headless, which would let shell tests run against the real compositor instead of sway.
- Memory profile over a full day of live desktop use.
