# Development notes

How the code is put together, built and tested. For what the shell does and why, see [design.md](design.md).

## Runtime

The shell is TypeScript on Node 26, using GTKX 2.0 with React, Effect 4, and Atom for UI state.

Package versions in `package.json` stay pinned exactly.

From milestone 2, system services use the GIR files of libraries the OS image already ships: `Wp-0.5` (WirePlumber), `NM-1.0` (NetworkManager), and `UPowerGlib-1.0` (UPower). Services without a library, like logind, BlueZ and power-profiles-daemon, talk D-Bus directly through `src/services/dbus/client.ts`, and so does UPower's keyboard backlight, which `UPowerGlib` doesn't cover.

The polkit agent runs inside the shell process via `Gio.DBusConnection.registerObjectWithClosures2` and `PolkitAgent.Session`, verified on GTKX 2.0.

### Runtime checks

The runtime is settled on Node 26 + GTKX, with two remaining follow-up checks still open:

- [x] Layer-shell bar follows hotplug and survives zero monitors (verified per-monitor in milestone 1; shell tests now cover the single-bar default)
- [x] Idle CPU is close to zero (about 0.05% over a minute, headless)
- [x] Testing with `@gtkx/cli/vitest-plugin` works
- [x] Feels good to work in
- [ ] Memory stays flat over a full day of live use
- [ ] The shell builds offline inside BuildStream

The repo is a single package until the settings app starts, then it becomes a pnpm workspace.

## Code structure

### Layout

`src/` splits into three layers with one-way dependencies (`ui/` → `state/` → `services/`), plus `src/cli/` for `effect/cli` subcommands and `src/index.tsx` as the entry point. Import files directly; no `index.ts` barrel files. `native/` holds the small native helpers the shell runs, like the [PAM helper](#pam-helper).

- **`src/services/`** holds Effect services, layers and OS/GObject watchers (anything talking to GDK, GIO, GTK CSS providers, systemd, sysfs, system GIR libraries, D-Bus). No React, no Atoms.
- **`src/state/`** holds `runtime.ts` and the reactive Atoms that bridge `services/` to the UI, plus shared domain logic. No React or GTK widgets.
- **`src/ui/`** holds GTKX components (`shell.tsx`, `theme.ts`, `components/` for shared primitives, and one folder per top-level shell surface such as `bar/`, with its sub-widgets and view-only helpers nested inside). Components read and trigger atoms from `state/` and never import `services/` directly.
- **`src/cli/`** holds the `effect/cli` command tree (`cli.ts` and one file per subcommand in `commands/`). Subcommands invoke `ShellActions` without loading GTK.

### Services

Anything that talks to the system is an Effect service with a layer: monitors, the command runner, later network, Bluetooth, audio and the rest.

Optional services never fail while starting. If the system piece is missing (no BlueZ, no battery), the service still starts and reports "unavailable" in its state, and its part of the UI hides. All services share one runtime, and one layer failing to build would fail every atom that uses it.

### Audio and privacy

`Audio` (`src/services/audio/audio.ts`) is the shell's own WirePlumber client, through `Wp-0.5`. It connects on first use and only once, like `Battery`, and reports `available: false` when PipeWire can't be reached. A connection attempt that fails or times out closes whatever it opened. If PipeWire goes away later, such as when it restarts, audio stays unavailable until the shell restarts. Volumes and defaults go through WirePlumber's `mixer-api` and `default-nodes-api` plugins, the same ones `wpctl` uses, so device routes and saved volumes behave as in other desktops. Volumes use the plugin's cubic scale, the percentages GNOME and pavucontrol show.

- **The plugins' API is action signals** their modules add at runtime, so GIR has no bindings for them. The service calls them with `GObject.signalEmitv` and listens with `GObject.signalConnectClosure`.
- **`wp_init` only sets up PipeWire and its types.** Its log flags take over GLib's log handler, and asking for them twice aborts the process.
- **Changes run one at a time and wait for PipeWire to apply them,** since WirePlumber keeps reporting the old volume or default until then, and a quick second key press would step from it. A change waits for the plugin's `changed` signal, or a second at most.
- **Signals only tick.** The state stream's handlers push an empty tick into a sliding buffer of one, so a burst of signals reads the state once, and the state is read in the stream after the signal, never inside it.
- **Effect resumes a waiting fiber inside the GObject signal that woke it.** Code woken by a WirePlumber signal, including the state stream, yields with `Effect.yieldNow` before it frees WirePlumber objects, reads the state or calls into a plugin again. Disconnecting from PipeWire inside a plugin's signal frees the plugin while it's still emitting, which crashes the process.
- **Privacy indicators** come from PipeWire's graph (`src/services/audio/privacy.ts`): an app's running input stream linked to a microphone, a camera (a video source with a device behind it), or a screencast (a video source without one). Idle streams, level meters and recordings of a speaker don't count.

### Network, Bluetooth, battery, power and appearance

These back Quick Settings, and follow the same rules as `Audio`: each connects on first use, never holds up or fails the shared runtime, and reports `available: false` (or `present: false` for the battery) when its daemon or hardware is missing. Their signal handlers only tick, a burst of ticks reads the state once, and the state is read after the signal has finished.

- **`Network`** (`src/services/network/network.ts`) is a libnm client, through `NM-1.0`. libnm follows NetworkManager restarting on its own. Wi-Fi counts as on only when it's turned on and no hardware switch blocks it, which `wifiHardwareEnabled` reports. Wi-Fi networks with the same name count as one, at the strongest access point's strength. Strengths change with each scan, which the device's `last-scan` reports, and the connected access point's strength is followed between scans. Joining a network uses its saved connection, or joins an open network directly; a new personal (WPA/WPA2-PSK or WPA3-SAE) network goes through `connectWifiWithPassword` (scoped to the current user when system-wide saves aren't already permitted, waiting up to 90 seconds, and deleting the saved connection if it fails, times out, or is cancelled), while enterprise and WEP networks still fail with `WifiCredentialsRequired` since they belong in Settings. Joining a real secured Wi-Fi network is verified by hand on hardware. libnm marks `Device.filterConnections` as unsafe for bindings ([gobject-introspection#305](https://gitlab.gnome.org/GNOME/gobject-introspection/-/issues/305)), and calling it crashes libnm when the client is freed, so saved connections are checked one at a time with `Device.connectionValid`, as libnm's documentation recommends. The wired network only shows while an Ethernet device has a cable plugged in, which its `carrier` reports; turning it off disconnects the device, which keeps it from connecting again on its own, and turning it on lets NetworkManager pick its best saved connection. Saved VPN and WireGuard connections are listed with how far along each one's active connection is, which each active connection's `state-changed` reports, since VPNs have no device of their own.
- **`Bluetooth`** (`src/services/bluetooth.ts`) reads BlueZ's objects with `GetManagedObjects` and reads them again on `InterfacesAdded`, `InterfacesRemoved`, `PropertiesChanged`, or BlueZ starting or stopping. Device property changes only count when they touch something the shell shows (paired, connected, name or icon), since devices in range change their signal strength and advertising data many times a second during a scan. It controls the first adapter and lists that adapter's paired devices, with `org.bluez.Battery1`'s percentage when a device has one.
- **`Battery`** (`src/services/battery.ts`) is the shell's one UPower client. It reads UPower's display device, which combines every battery, and whether the machine is on battery, which `Idle` uses to pick its timeouts. It also lists connected devices with a battery, like wireless mice, headsets and controllers, from `Client.getDevices2`, leaving out the machine's own batteries and power supplies and devices that report no charge. It sorts them lowest charge first, so Quick Settings' capsule never leaves out one running low, and names a device that reports neither model nor vendor for its kind, like "Mouse".
- **`PowerProfiles`** (`src/services/power-profiles.ts`) reads and sets `org.freedesktop.UPower.PowerProfiles`'s properties, and follows the daemon starting or stopping.
- **`KeyboardBacklight`** (`src/services/keyboard-backlight.ts`) reads and sets UPower's `org.freedesktop.UPower.KbdBacklight` as a level from 0 to 1, rounded to the keyboard's own steps, and reports how many steps it has so Quick Settings' slider can snap to them. It follows UPower's `BrightnessChanged` signals, which the keyboard's own keys send too, and UPower starting or stopping. UPower only has the object on machines with a keyboard backlight.
- **`DarkStyle`** (`src/services/dark-style.ts`) reads and writes GNOME's `org.gnome.desktop.interface` `color-scheme` setting, `prefer-dark` or `default`, which xdg-desktop-portal-gnome passes on to apps. Opening a GSettings schema that isn't installed aborts the process, so it looks the schema up first and reports unavailable without it.
- **`Logind`** also reboots and powers off the machine. Like suspending, rebooting and powering off never ask polkit for a password. It logs out by stopping `graphical-session.target` in the user's systemd manager on the session bus, not with logind's `Session.Terminate`: that only kills the login's own processes, so a compositor running as a user unit, like `niri.service`, would outlive it and the next login would find a session already running. It follows `sleep` in the Manager's `BlockInhibited` for `Idle`, subscribing to `PropertiesChanged` before reading it and reading it again when a change only invalidates it. Without logind it reports no inhibitor, so suspending never waits forever.

### Tray

`Tray` (`src/services/tray/tray.ts`) is a StatusNotifierItem host on the session bus, with its own `org.kde.StatusNotifierWatcher` for when no other shell has one. Like the other services, building it touches no D-Bus: the watcher and host run while something subscribes to `items` (the `trayItems` atom), shared by every subscriber, and stop when the last one goes. Its controls connect to the session bus when called.

- **The watcher** asks for its name without replacing anyone, so while another shell like Noctalia holds it the bus keeps the request queued and hands the name over when that shell exits. It accepts apps that register by bus name (`/StatusNotifierItem`) or, like Ayatana apps, by object path, rejects anything that's neither with `InvalidArgs`, and drops an app when its bus name or the connection that registered it leaves the bus.
- **The host** owns `org.kde.StatusNotifierHost-<pid>` and registers it with whichever watcher owns the name, again each time a new one starts, then reads the items through that watcher over D-Bus, so it works the same alongside another shell. Each item's properties are read again after its change signals (`NewIcon`, `NewStatus` and the rest, or `PropertiesChanged`). A property in the wrong shape reads as left out instead of losing the whole item, and pixmaps whose bytes don't fill their size are skipped. Items keep their `status`, so the bar can hide passive ones.
- **Menus** are read from the item's `com.canonical.dbusmenu` when asked, after a best-effort `AboutToShow` that gets a second at most. Hidden entries and separators at the start, end or next to each other are left out at every level, and mnemonic underscores are removed from labels. A menu read fails with `TrayCallFailed` instead of reading as empty, and the next read interrupts one still running.

The shell mounts `trayItems` at startup, beside the idle watcher, so the watcher and host stay on the bus while there's no bar and apps' icons are there when one comes. The bar's tray (`src/ui/bar/tray/`) looks an icon name up in the app's `IconThemePath` folder through an icon theme of its own, built fresh for each lookup so one app's icons never reach another's lookups or the shell's theme and files an app writes there before `NewIcon` are seen, then in the default theme, then draws the smallest pixmap at least 28px wide (14px at 2×, else the largest) as a `Gdk.MemoryTexture` (`A8R8G8B8`, built once per pixmap), and else shows `application-x-executable-symbolic`. A menu entry's icon name is used only when the default theme has it, else its PNG bytes are decoded with `Gdk.Texture.newFromBytes`, and an icon that's missing or won't decode is left out. Each open menu is read fresh, and a submenu without loaded children is read with `openTraySubmenu` when it's opened. A read that finishes after the menu moved to another level or closed is dropped. Wayland doesn't tell the shell where its windows are, so clicks reach apps at 0, 0.

### Notifications

`Notifications` (`src/services/notifications/notifications.ts`) is the `org.freedesktop.Notifications` daemon. Like `Tray`, building it touches no D-Bus: it serves while something follows `events`, and asks for the name with `BusNameOwnerFlags.NONE`, so it waits behind another daemon like Noctalia's instead of replacing it.

- **Calls only publish.** `Notify` hands out the id (reusing `replaces_id` only while that notification is still open, like GNOME Shell), replies, and publishes the unpacked arguments. The stream reads them after the call has finished: hints are decoded one at a time with Schema, so a hint in the wrong shape reads as left out, and the desktop entry is looked up with `GioUnix.DesktopAppInfo` for a missing app name or icon.
- **Pictures** follow the spec's order: `image-data`, `image-path`, `app_icon`, then `icon_data`, then the desktop entry's icon. `image-data` is kept only as 8-bit RGB or RGBA whose bytes fill its size, and a `file://` URI becomes a path.
- **Body markup is rebuilt, not checked.** `toSafeMarkup` decodes the entities the spec allows, escapes all text, keeps only `<b>`, `<i>` and `<u>` as a properly nested set, and drops every other tag with its text kept, so nothing an app sends can make Pango fail to parse it.
- **`close` and `invokeAction`** send `NotificationClosed` and `ActionInvoked` for ids that are still open, so an id is never closed twice. `CloseNotification` from an app sends `NotificationClosed` with reason 3 and an event.
- **`send`** calls `Notify` on whichever daemon has the name, the shell's own included.

`DoNotDisturb` (`src/services/notifications/do-not-disturb.ts`) keeps its value in a `SubscriptionRef` and in `$XDG_STATE_HOME/hydatos-shell/do-not-disturb.json`, the same way `AppUsage` keeps its file: read the first time it's used, stored as JSON through an Effect Schema codec, and written to a temporary file and renamed into place. A missing or corrupt file starts it off and a failed write is logged, so it never fails the shell.

`NotificationCenter` (`src/services/notifications/center.ts`) keeps the list, the banner queue and the unseen dot. Its logic, `makeNotificationCenter`, is plain Effect, so its logic test drives banner timeouts with `TestClock`. Every control changes the state before it returns. The banner's timer is a sleep in a `FiberHandle`, started again whenever the banner changes or the pointer leaves it, and paused with the time it had left while the pointer is over it. The service runs the center in an `RcRef` only while something follows its `state`, which the `notificationState` atom does while the shell mounts `shownNotifications`, at startup beside the tray, so the daemon is on the bus before any bar shows. `shownNotifications` reads `notificationState` only while the notifications module is on, so turning the module off stops the daemon and gives up its bus name, and the clock reads it too, so it never starts the daemon either. The clock button counts its panel open and closed in an effect, only while there are notifications, so the count stays right however the panel goes away.

The banner's layer-shell window has its full size from its first frame, so the compositor never sees it grow: the card drops in with a CSS animation once the window maps, and fades out with an `Adw.TimedAnimation` on its opacity, whose `done` unmounts it (Adwaita finishes straight away with animations off, as in tests). Its expiry bar is two `GtkProgressBar` halves in a homogeneous box with no spacing, the left one `inverted`, so both drain toward the flat seam in the middle; their troughs are transparent, so only the accent shows. One `Adw.TimedAnimation` with a callback target sets both fractions over `bannerDuration` from the notification center, so pausing and resuming with the pointer, like the center's timer, keeps them mirrored. Only the right half is in the accessibility tree. The bar starts its animation from an effect that waits for the `map` signal, rather than from `onMap` state: a replaced banner's new bar maps while React is still inserting it, and a state update then logs React's "hasn't mounted yet" warning.

Each notification gets its own banner window, keyed by its ID. When the banner changes to another notification, the shown one fades out first, and only its finished fade-out swaps in the next, which mounts fresh, so it drops in with a full expiry bar. A replaced notification keeps its ID and window and updates in place, and its expiry bar starts over. A banner that starts fading tells the center the pointer left, since its window can go before the pointer does, which would otherwise hold the next banner's timer forever. The card clips its children to its rounded corners with `overflow: hidden`, which leaves its own shadow alone. The bar's countdown is only tested with animations turned on through `render`'s `areAnimationsEnabled`.

Every service calls D-Bus methods through `callDBus`, which doesn't start a service that isn't running: a missing daemon reads as unavailable, or fails the call, instead of being activated. `Polkit` needs polkitd, which the bus starts on demand, so it asks the bus to start it with `startDBusService` before registering its agent. `TimeZone` only listens for timedated's changes, which never starts it. `Network` and `Battery` go through libnm and UPower's own clients instead.

### Media

`Media` (`src/services/media/media.ts`) follows MPRIS2 players on the session bus. Like `Tray`, building it touches no D-Bus: players are followed while something follows `players` (the `mediaPlayers` atom), which the shell mounts at startup so the media keys always have the list.

- **Players come and go by name.** It lists the bus's names with `ListNames` and lists them again after each `NameOwnerChanged` for an `org.mpris.MediaPlayer2.*` name, following new ones and closing the scope of ones that left. Each player is read with `GetAll` on both `org.mpris.MediaPlayer2` and `org.mpris.MediaPlayer2.Player`, then again after `PropertiesChanged` on either. The handlers only tick into a sliding buffer of one, and reads yield with `Effect.yieldNow` first, so a burst of changes reads once and never inside the signal.
- **Parsing** (`parse.ts`) decodes each property and metadata field on its own with Schema, so one in the wrong shape reads as left out. `xesam:artist` is joined with commas, and also taken as a single string, which some players send. Missing capabilities read as the spec's defaults: `CanControl` true, the rest false.
- **`lastActiveAt`** is set from Effect's `Clock` each time a player starts playing, or is first seen playing. `sortPlayers` puts playing players first, then the most recent `lastActiveAt`, keeping discovery order otherwise. The first player is the one the media key actions (`mediaPlayPause`, `mediaNext`, `mediaPrevious` in `src/state/media.ts`) control.
- **Art** (`art.ts`) is decoded into a `Gdk.Texture` in the service, so an image GDK can't read never reaches a widget. `file://` and base64 `data:` URLs decode directly. `http(s)://` URLs download with Effect's `FetchHttpClient`, within 5 seconds and 2 MB. Textures sit in an Effect `Cache` of 16, and failures are kept as null for a minute, so metadata ticks never refetch. Art loads in the background after the track's details are published, so a slow download never holds up a new title.
- **Controls** (`playPause`, `next`, `previous`, `raise`) go through `callDBus`, so they never start a player, and log a warning instead of failing.

The clock panel's cards (`src/ui/media/media-controls.tsx`) keep unavailable buttons sensitive and switch `focusable`/`canTarget` instead, like Clear and the TodayButton, so a player dropping an action mid-click doesn't push keyboard focus out of the popover. Text uses `FittedLabel`, so a long title can't widen the 400px column.

### Launcher

The launcher's services live in `src/services/launcher/`: `launcher.ts` (the `Launcher` that starts apps and commands, shared with the command menu), `apps.ts`, `usage.ts` and `search.ts`.

- **`Launcher.launchApp`** starts apps with `launchUrisAsManagerWithFds`, giving them `/dev/null` as stdin, stdout and stderr. With plain `launchUrisAsManager`, GIO leaves those closed in the app whenever the shell's own are close-on-exec, so the app's first socket or file becomes its stdout, and a stray `printf` lands in it: Bazaar's daemon wrote its log into its own D-Bus connection that way and lost it. The descriptors are opened with `node:fs`, since Effect's `File` doesn't expose its descriptor, and closed with the launch's scope.
- **`InstalledApps`** reads `Gio.AppInfo.getAll()` each time it's asked, keeping apps whose `shouldShow()` is true, with each one's name, generic name, description, keywords and icon (`Gio.Icon.toString()`: a themed name or a file path). The `launcherCatalog` atom asks again on every opening, so apps installed or removed since show up without a restart.
- **`AppUsage`** keeps frecency in `$XDG_STATE_HOME/hydatos-shell/app-usage.json` (from `GLib.getUserStateDir()`), read the first time it's used, so building the shell's services never waits on the disk, and written with Effect's `FileSystem`, through a temporary file and a rename, as an Effect Schema JSON codec. Each launch sets an app's score to its decayed score plus one, stamped with `Clock`, and a score halves every 14 days. Entries that decay below 0.01 are dropped on the next write. A missing or corrupt file starts empty and a failed write is logged, so usage never fails the shell.
- **`searchApps`** (`search.ts`) is plain ranking with no Effect. An empty query sorts by decayed score, then name. Otherwise `fuzzysort` matches the name, generic name, keywords, desktop ID (without `.desktop`) and description, keeps the best weighted field (name 1, generic name 0.9, keywords 0.85, desktop ID 0.8, description 0.7, at least 0.3 overall), adds up to 0.05 for frecency, and returns the name's matched indexes.

The window (`src/ui/launcher/launcher-window.tsx`) shares `OverlayWindow` (`src/ui/components/overlay-window.tsx`) with the dialogs: a layer surface that exists only while shown, fading in and out with a crossfade (100ms unless set), with `EXCLUSIVE` keyboard while open and `NONE` as soon as it closes. Escape asks it to close on release rather than press, from a capture-phase controller on the window, so the window that gets the keyboard back never sees the key come up. The Polkit, power and Wi-Fi password dialogs build on `DialogWindow` (`src/ui/components/dialog-window.tsx`), which adds the dimmed backdrop, the centered card and the shared `dialogStyles`, and `useLastShown` keeps a dialog's last contents while it fades out. Its content is a five-row homogeneous `GtkGrid`, with the card spanning the last four rows from their top, which puts it 20% down any screen without measuring it and lets the list shrink on a short one. A capture-phase key controller moves the selection, so focus never leaves the search entry, and a click whose picked widget isn't inside the card closes it. Rows are keyed by app and reused across searches, so they still have their old places until the next layout: the selection scrolls into view with `Gtk.Viewport.scrollTo` only when the arrow keys move it, and typing scrolls back to the top. Pango markup can't read CSS variables, so match highlights use the system accent from `Adw.StyleManager` as a hex color, in the standalone dark variant that Adwaita's `--accent-color` uses for text.

### Settings

The settings live in `src/services/settings/`: `schema.ts` (the file's Effect Schema, its defaults and the JSON Schema), `resolve.ts` (reading each file over the ones below and turning the result into what the shell runs on) and `settings.ts` (the `Settings` service that reads and follows the files).

- **Parsing.** Files are parsed with `Jsonc.parse` from `effect/encoding`, which reports the 1-based line and column of a syntax error, then decoded with the `SettingsFile` schema with `onExcessProperty: "error"` and `errors: "all"`. Schema issues are formatted one per line as `field.path: reason`, with `Unknown setting` for unknown keys.
- **Merging** works on the files' own shape (`SettingsDocument`, every field filled in), from `defaultDocument` up: each object section is spread over the one below field by field, and everything else replaces. The idle steps' order is a filter on the schema's profiles, checked on each file and again on the merged idle section, since a user's step can clash with the OS's. Each wallpaper replaces the one below whole, `wallpaper.monitors` merges by connector, and `wallpaper.lockScreen` stays undefined until a file sets it, since `null` means the plain background. `resolveSettings` then turns the document into `ShellSettings`: seconds become `Duration`s, `commands` become `MenuEntry`s, or stay undefined for the launcher's defaults, and wallpapers become tagged `image` or `color` values, with a leading `~` expanded through `GLib.getHomeDir()`, the default fit filled in and per-monitor ones in a `Map`, so a connector never reads the object's prototype.
- **The JSON Schema** comes from the same schema with `Schema.toJsonSchemaDocument` (draft 2020-12, `onExcessProperty: "error"`), and every field has a `title` or `description` and its default, for editors' hover docs. `pnpm build` writes it to `dist/settings.schema.json` via `scripts/generate-schema.ts`.
- **Reading.** Like `Tray`, building `Settings` touches no files: the files are read while something follows `changes` or `errors`, shared by every follower through an `RcRef`. The `shellSettings` atom follows `changes` for the session, kept alive. The OS's file is the first of `GLib.getSystemConfigDirs()` that has one, read once. The user's comes from `GLib.getUserConfigDir()`, read with Effect's `FileSystem`. Each load sets a `SubscriptionRef` holding the settings and the mistakes found with them, so `errors` gives a follower that starts late the mistakes from the first load. A user file whose text hasn't changed since the last load isn't loaded again, so each broken version of the file is reported once.
- **Watching.** `FileSystem.watch` fails on a path that doesn't exist, and watching the file itself would lose it when an editor saves by renaming another file over it, so the service watches the file's folder and keeps the events for the file's name. While the folder is missing, it watches the nearest folder above that exists, until the next one down appears, then starts over, as it does when the watched folder is deleted. Each new watch reloads once it's in place (through `onReady`), since the file may have changed while nothing watched it. Events settle for 50ms first, so a save's several steps reload once.
- **State.** `moduleEnabled(name)` is false until the settings first load, so a module turned off never starts. The shell renders each module's windows only while it's on, and its actions check it too: `lockSession` does nothing with the lock screen off, the launcher's keybind reads it from a ref since actions are bound once at startup, and `idleWatcher` runs `runIdle` only with the idle module on, locking only with the lock screen on. `idleWatcher` and `menuEntries` read only their part of the settings, through atoms with `Equal.equals` equality, so other changes never start the idle time over or read the default menu entries again. `settingsErrorNotifier`, mounted at startup, logs each mistake and sends it as a notification through `Notifications.send`, to whichever daemon runs.

### Atoms

UI state lives in Atom.

- One runtime, built with `Atom.runtime` over all service layers and kept alive with `Atom.keepAlive`, so services last the whole session.
- Atoms are defined once, at the top level of a module. They're never created inside another atom, passed down as props, or put in React context.
- Things the UI watches (monitor list, network state) are `runtime.atom` over a stream. State atoms are read-only, so components can't write service state directly.
- Things the UI does (run a command, toggle Wi-Fi) are `runtime.fn` actions. A new call cancels one still running, which suits a slider; an action that's called for several things at once, like `setVpnActive` disconnecting every VPN in use, sets `concurrent: true` instead.
- Atoms that come in sets use `Atom.family`, keyed by an id string, not an object.
- The backlight has no change signal, so `brightnessLevel` reads it when first used, the brightness actions refresh it after each change, and Quick Settings refreshes it each time it opens, which picks up changes made outside the shell.
- `keepAwake` is a plain writable atom, kept alive and off at each start. While it's on, `idleWatcher` runs nothing instead of the idle steps, so turning it on stops them and puts the brightness back, and turning it off starts the idle time over.
- Quick Settings counts its open panels in `openQuickSettingsPanels` rather than setting a flag, so with a bar on every monitor one panel closing never lets the OSD back while another is open.
- `launcherOpen` is a plain atom that `toggleLauncher` and `closeLauncher` write. `launchDesktopApp` closes the launcher, records the launch and starts the app, and is kept alive because the launcher unmounts as it closes.
- The power dialog's countdown (`requestPowerAction`) and action runner (`runPowerAction`) are kept alive so Quick Settings or the dialog closing doesn't interrupt them while a countdown or D-Bus call is still in flight. Writing `Atom.Reset` to `requestPowerAction` cancels the countdown and clears `powerConfirmation`. Its logic test drives the minute with fake timers.
- Components read atoms with `useAtomValue`, run actions with `useAtomSet`, and handle `AsyncResult` failures with an exhaustive match on the error tag.

A provider that waits on one service and shows an error screen only fits where a whole screen depends on that service.

### Rules

- **Call `application.hold()` at startup.** Without it the shell quits when the last monitor goes away. GTKX only offers `hold()` and `release()`; `inactivityTimeout` only delays the quit.
- **UI handlers only start actions.** A click handler calls an action's setter and changes nothing but local UI state, such as closing a popover, so failures land in its `AsyncResult` instead of being thrown. On GTKX 2.0 an error thrown in a signal handler is an uncaught exception, which ends the shell.
- **Bars are layer-shell windows** that stay hidden until layer-shell is set up, and take the keyboard only while one of their dropdowns is open. Left on demand, niri keeps the keyboard on the bar after a dropdown closes, which breaks Alt+Tab until a window is clicked. Each `BarDropdown` counts itself open through the bar's `BarDropdownTracker` context while mapped, with a paired effect, so moving straight from one dropdown to another never drops to `NONE` between them, and one that unmounts open still counts itself closed. A popup only gets the keyboard, for Escape and arrow keys, if its bar already allowed it when the popup opened, and gtk4-layer-shell applies a new keyboard mode only on the bar's next frame. So a raw capture-phase press on the bar switches it to `ON_DEMAND` ahead of the release that opens a dropdown, and it drops back to `NONE` 300ms after the release unless a dropdown opened. Tray menus open on release for the same reason. The bar never becomes active on its own, and `@gtkx/testing`'s `render` waits for the window it renders to become active, so the bar's test mounts it after rendering.
- **Wallpapers are layer-shell windows** in the `hydatos-wallpaper` namespace, one per monitor, on the background layer with an exclusive zone of -1, so they cover the bar's space, and no keyboard. `WallpaperSurface` in `src/ui/wallpaper/` draws one for both the desktop and the lock screen: a `GtkPicture` for an image, or a box colored through GTKX's `style` prop, which reuses one rule per widget rather than making a `css` class per color, over the `--hydatos-lock-bg` backdrop. It's a `GtkStack` that crossfades to a new wallpaper only once its image has loaded, and drops the old page when the crossfade ends, or straight away with animations off. Images are decoded by the `wallpaperTexture` atom family in `src/state/wallpaper.ts`, keyed by path, so monitors and the lock screen showing one file share a texture, which is let go once nothing shows it. A file that can't be decoded reads as null and logs a warning. The lock screen draws it under a `GtkOverlay` with a scrim and `LockScreenContent` on top, both see-through; the scrim and wallpaper never take input.
- **Menus and panels from the bar are `BarDropdown` popovers,** GNOME-style cards that slide down out of the bar. The panel size is for the larger ones, like the clock panel.
- **Sliders only act on the user's own moves.** Quick Settings' sliders send changes from GTK's `change-value` signal, which only user input emits, never from a new value coming back from the system, so an update can't echo into another change. While a change is still being applied, the slider stays where the user put it, so an older value arriving mid-drag doesn't pull it back. Otherwise it follows the system's value, so the next change never starts from an old drag position. A slider with steps, like the keyboard backlight's, handles the move itself and rests only on a step, sending a change only when the step changes; the arrow and Page keys move it a whole step. Its steps aren't marked, since GTK's scale marks turn Adwaita's round knob into a pointed one. The keyboard backlight's slider also holds the level picked there until UPower reports it, since that comes a moment after the call returns.
- **Quick toggles are tiles from hooks.** Each tile's hook (`useWifiToggle`, `useVpnToggle` and so on, next to the panel) returns a `QuickToggleTile`, or null to hide it, and the panel lays them out two to a row with each row's drawers below it. A tile with a drawer is a split pill with an arrow; one without, like Dark Style, is a single round button that only turns the feature on or off.
- **Quick Settings keeps its width.** The panel asks for 360px, but GTK sizes it to its widest child's natural width, and an ellipsizing label's natural width is its whole text, even inside a closed drawer's revealer, and doubled by the homogeneous rows of two tiles. So names that can run long, in tiles and drawer rows, use `FittedLabel` from `drawer.tsx`, which asks for almost no width and takes what it gets with `hexpand`. The header's battery capsule shows at most three batteries, which fit beside Lock and Power.
- **Styles live next to their component,** as `css` classes from `@gtkx/css`. Colors come from `theme` in `src/ui/theme.ts`, which are CSS variables the user stylesheet can override, and the accent from Adwaita's `--accent-bg-color`. A part users may want to restyle gets a plain `hydatos-` class next to its generated one. Those classes and the variables are listed in the README, so treat them as a public API. Nested selectors use GTK's CSS node names, which aren't always the widget's name: `GtkCenterBox` is `box`.
- **The user stylesheet** loads at GTK's user priority, above the shell's own styles, so its rules always win. It reloads when the file changes.
- **Only services connect to GObject signals,** through `Stream.callback`. The signal handler only pushes the value into the stream. Disconnecting happens in the stream's finalizer.
- **One logger,** installed with `Atom.runtime.addGlobalLayer`. It writes to stderr with syslog `<N>` priority prefixes, so `journalctl --user -u hydatos-shell -p err` shows only errors. Use `Effect.annotateLogs` and `Effect.withLogSpan`, and log the full `Cause` on failures.
- **The settings file** is parsed with Effect's JSONC parser and checked with an Effect Schema. The JSON Schema that ships for editors is generated from that same schema, never written by hand. The settings app edits the file in place with `jsonc-parser`, so comments survive. See [Settings](#settings).

### Effect vs GLib

Effect's platform services (`FileSystem`, `ChildProcess` and `Path`, wired to `@effect/platform-node` in `src/state/runtime.ts`, and `Socket`, opened with `@effect/platform-node/NodeSocket`) are the default for I/O, rather than raw `node:*` modules, so services stay portable if we ever swap platforms. GLib comes in only where GTK or the desktop needs it. GLib calls still run inside Effect, through `Effect.sync`, `Stream.callback` and finalizers; these rules only pick the library underneath.

1. **Time is always Effect:** `Clock`, `Schedule` and `Effect.sleep`, never `GLib.timeout_add`, so fake timers or `TestClock` drive it in tests. The clock ticks on the minute with `Schedule.cron`.
2. **Decide each step on its own.** Use GLib if the step touches a GTK or GLib object or needs desktop knowledge: XDG folders, D-Bus, launching `.desktop` apps, MIME types, monitors. Otherwise use Effect's platform services as they are, never rebuilt on top of GLib or raw `node:*` APIs. If you're unsure, use Effect. The settings file takes its folder from `GLib.getUserConfigDir()` and is read and watched with Effect's `FileSystem`. The command menu runs `systemd-run` with Effect's `ChildProcess`. The backlight is read from `/sys/class/backlight` with Effect's `FileSystem` and changed through logind's `SetBrightness` over D-Bus, which needs no root.
3. **Once data is headed into or out of a GTK or GLib object, keep that whole job in GLib.** The user stylesheet goes into a CSS provider, so GIO opens it, watches it and reports its errors, without passing through Effect's `FileSystem`.
4. **Wayland protocols GTK doesn't expose are spoken directly** over Effect's `Socket`, on the shell's own connection to `$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY`. `IdleMonitor` does this for `ext-idle-notify-v1`, with the small wire format codec in `src/services/wayland-wire.ts`. It asks for `get_idle_notification` rather than `get_input_idle_notification`, so apps that inhibit idle, like a playing video, hold it off.
5. **Make a service when something changes over time or a test has a reason to replace it,** and name it after what the shell needs, not after the library. `Monitors` turns GDK's monitor signals into a stream. A one-off call like `GLib.getUserConfigDir()` needs no service.

Effect's `ChildProcess` owns a child's lifetime by default: it signals the child's process group after it exits and kills the child when the fiber is interrupted. A process that must outlive the shell, like a launched app, needs `detached: false` and `handle.unref`, as `Launcher` does.

## Shipping

- The OS's BuildStream build compiles the shell against the image's own GIR files. Development uses the same files from the host, including gtk4-layer-shell's.
- The shell runs with `LD_PRELOAD=libgtk4-layer-shell.so.0`, set by its launcher. gtk4-layer-shell has to load before `libwayland-client`, and GTKX loads each library only when it's first used, after GTK.
- `packaging/` holds the files the OS installs around `dist/`:
  - `hydatos-shell` goes to `/usr/bin/hydatos-shell`. It runs `bundle.mjs` from `/usr/lib/hydatos-shell/` (or `$HYDATOS_SHELL_DIR`) with the Node next to it, or the one on `PATH` if there isn't one, and preloads gtk4-layer-shell only when starting the shell, since subcommands never load GTK. `HYDATOS_SHELL_DIR=./dist ./packaging/hydatos-shell --version` runs it against a local build.
  - `hydatos-shell.service` goes to `/usr/lib/systemd/user/hydatos-shell.service`. It's a plain user unit tied to `graphical-session.target`, so once enabled any compositor that starts that target starts the shell, and it restarts the shell if it crashes.
- BuildStream builds with the image's `nodejs26` and a small local `pnpm` source plugin in the OS repo, which fetches the locked packages for an offline build. `gtkx codegen` and `gtkx build` then run against the image's GIR files.
- The shell runs on its own copy of Node inside `/usr/lib/hydatos-shell`, kept off `PATH`. A single executable application is out because GTKX has a native addon.
- `pnpm build` writes everything that goes into `/usr/lib/hydatos-shell` to `dist/`, including the [PAM helper](#pam-helper). BuildStream builds the helper as its own small `kind: cargo` element instead, with `cargo2` sources from its `Cargo.lock` and `buildsystem-rust.bst`, and `hydatos-shell.bst` depends on it. The OS ships the `hydatos-shell` PAM service file.
- Releases are 0.x git tags. No release tarballs.
- CI (`.github/workflows/ci.yml`) runs `pnpm check`, `pnpm test` and `pnpm build` in a Fedora 45 container, which ships the system libraries and GIR files the shell and the test sway build against. It caches the test sway, the PAM helper's Cargo build and the pnpm store.

## Tools

All development happens on the host. The Hydatos image ships development headers and a C toolchain. mise provides Node 26, pnpm, uv, meson, ninja and Rust, with `lockfile = true` and a committed `mise.lock`. Commands are pnpm scripts, without mise task aliases.

`pnpm dev` runs the shell in the current session with gtk4-layer-shell preloaded, so it adds bars to your real monitors. `pnpm dev --headless` runs it on a private headless display instead.

`pnpm check` lints, type-checks and checks formatting in about a second, and `pnpm fix` fixes what it can. `pnpm test` runs the tests on their own.

### Lint and type check

`oxlint.config.ts` extends Cloudflare's Oxlint preset and @effect/tsgo's correctness and anti-pattern rules. `effect-tsgo oxlint` runs Oxlint with the Effect rules, type-aware through `oxlint-tsgolint`, and its `typeCheck` option reports TypeScript's own errors, so there's no separate `tsc` step. The config turns off the few rules that clash with GTKX or Effect, each with its reason. A one-off exception is an `oxlint-disable-next-line` comment with a reason after `--`, and an exception that no longer applies fails the check.

### Test compositor

The tests need a compositor that supports layer-shell. weston doesn't, and sway isn't packaged by the image, mise or conda-forge. Adding a second compositor to the image only makes sense as a session option, so the project builds its own.

`scripts/build-sway.ts` builds a pinned sway and wlroots into `.cache/sway/<sway>-<wlroots>` (git-ignored) and links `.cache/sway/bin` to it. It exits right away if that version is already built. mise's `_.path` puts `.cache/sway/bin` on `PATH` inside the project. `pnpm test` runs it before Vitest.

The versions are the `swayVersion` and `wlrootsVersion` constants at the top of the script: sway 1.12 with wlroots 0.20.2. To update, check the tags at [sway](https://github.com/swaywm/sway/tags) and [wlroots](https://gitlab.freedesktop.org/wlroots/wlroots/-/tags), and pick the wlroots release that sway's `meson.build` asks for.

The script builds both statically and turns off everything the tests don't use: the DRM backend, Xwayland, man pages, the tray, swaybar, swaynag, the wallpaper and shell completions. It never downloads subprojects. Warnings aren't errors, because libinput 1.32 deprecates `LIBINPUT_CONFIG_SCROLL_CIRCULAR`.

`@gtkx/cli/vitest-plugin` starts sway headless in each test worker, with its own runtime directory under `/tmp/gtkx-xdg-*`. It doesn't set `SWAYSOCK`, so shell tests look for `sway-ipc.*.sock` in `$XDG_RUNTIME_DIR`.

### PAM helper

The lock screen checks passwords with `hydatos-shell-pam`, a small Rust program in `native/hydatos-shell-pam/` that links the system's libpam through the [`pam-client2`](https://crates.io/crates/pam-client2) crate. Node has no PAM bindings, and a separate program keeps libpam and its modules, which block while they work, out of the shell process. `Authenticator` runs it with the username as its argument and the password on stdin, exactly as typed with no trailing newline. It exits 0 when PAM accepts the password and 1 otherwise, with PAM's reason on stderr, which goes to the journal. The password never appears in arguments, the environment or logs. The helper forbids `unsafe` code and keeps the password in [`zeroize`](https://crates.io/crates/zeroize) buffers that wipe themselves when dropped. The one copy it can't wipe is a short-lived one inside `pam-client2`, which then hands PAM its own copy that PAM wipes.

It uses the first PAM service whose file exists in `/etc/pam.d` or `/usr/lib/pam.d`: `hydatos-shell`, which Hydatos ships, then `system-auth`, `common-auth` and `login`. An expired password still unlocks, so the session never stays locked for good.

`scripts/build-pam-helper.ts` builds it with Cargo from mise's `rust`, keeping Cargo's `target/` in `.cache/pam/target`. `pnpm dev` and `pnpm test` copy it into `.cache/pam` (git-ignored), and mise's `[env]` points `HYDATOS_SHELL_PAM_HELPER` there. `pnpm build` puts it in `dist/` next to the bundle. Without the variable, the shell runs `/usr/lib/hydatos-shell/hydatos-shell-pam`. If the helper is missing, unlocking fails with an error in the journal, but the shell still starts.

`Cargo.lock` is committed, since BuildStream's `cargo2` source needs it for an offline build. `pnpm check` runs `cargo clippy` and `cargo fmt --check` on it, and `pnpm fix` runs `cargo fmt`.

To check it by hand, run `printf '%s' 'your password' | .cache/pam/hydatos-shell-pam "$USER"; echo $?`.

## Testing

### Tiers

| Tier   | Command            | Runs                                                                       | Used for                                              |
| ------ | ------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| Local  | `pnpm test`        | Every time, in the GTKX sandbox on your machine                            | Logic, components and the whole shell                 |
| System | `pnpm test:system` | In CI and when touching system code, in a container from the Hydatos image | Promises that need a real systemd and system services |

The local tier runs in a sandbox per test worker: headless sway, private D-Bus, in-memory GSettings and temporary files, so tests never touch the real session. From milestone 2, session services run as private copies in that sandbox: PipeWire with a pretend speaker, a small test app with a tray icon, and our own notification daemon.

The system tier runs the same tests in a container started from the Hydatos image, with systemd running inside it as on a real machine. That gives a real systemd user manager, logind, NetworkManager with virtual network devices, power-profiles-daemon in its fallback mode, and possibly UPower with a fake battery. Hydatos is just a compatible OS with all the standard services; tests there must not rely on anything Hydatos-specific. The system tier starts once Hydatos publishes images.

### Kinds

| Kind       | Tier   | Checks                                                              | Runs on                                   |
| ---------- | ------ | ------------------------------------------------------------------- | ----------------------------------------- |
| Logic      | Local  | Dense logic with many cases, like the calendar's month grid         | Plain Node                                |
| Component  | Local  | One part of the shell, used the way a person uses it                | Real GTK in headless sway                 |
| Shell      | Local  | Promises that need the whole shell, like the bar following monitors | The built shell in headless sway          |
| System     | System | Promises that need system services, like apps outliving the shell   | The Hydatos container                     |
| Hand check | None   | What only real hardware has, like Bluetooth                         | A person, against the milestone checklist |

### When a test is worth writing

A test has to pass all five:

1. **It names the mistake it catches.** You can finish the sentence "this fails if someone…".
2. **Nothing else catches that mistake already,** neither another test nor the type checker. One test per mistake.
3. **It checks what someone can observe:** what the user sees, or what another program relies on. Never internal steps.
4. **It uses the most real version of each dependency that can run privately.** A fake is allowed only when neither tier can run the real thing, with the reason written next to it.
5. **It runs at the lowest kind that can see the behavior.** Logic before component, component before shell, shell before system.

Until the system tier exists, the command menu's and the launcher's component tests use temporary stand-ins for `Launcher` and `Notifications`, and launching real apps/commands is a hand check, apart from `Launcher`'s own test, which launches a script from a temporary `.desktop` file and checks its stdin, stdout and stderr are open on `/dev/null`. It points `XDG_DATA_HOME` at a temporary folder before GIO first looks for apps, and runs in the `ui` project for its private D-Bus, where no systemd takes the scope. The launcher's test also replaces `InstalledApps`, since the worker lists the host's real apps, which differ between machines, and uses the real `AppUsage` on a temporary file. `AppUsage`'s logic test drives the 14-day decay with `TestClock`. Any other stand-in must have its reason written next to it.

`Settings`' test runs the real service on files in a temporary folder with `it.live`, since watching needs real time: creating the folder and file, editing it, saving through a rename, deleting the file or its folder, and a broken save, which is reported once while the last working settings stay. Merging and error messages are logic tests on `applySettingsText`, choosing the bars' monitors is a logic test on stand-ins with a connector, since GDK lists real monitors only with a display, and picking each monitor's desktop and lock screen wallpaper is a logic test on resolved settings. `WallpaperSurface`'s component test loads real PNGs written with `Gdk.MemoryTexture`, a broken file and a missing one, and checks the colors on screen through `screenshot`. The lock screen's test reads a temporary settings file through the real `Settings`, and changes it while locked. Whether niri actually puts the wallpaper in the backdrop is a hand check, since the test compositor is sway. Component tests that read settings get the real `Settings` from `tests/fixtures/settings.ts`, reading a file in a folder that's never made, so they have the built-in defaults. The shell test starts the shell with `XDG_CONFIG_HOME` and `XDG_CONFIG_DIRS` on an empty temporary folder, so the session's own settings and style never reach it.

The idle steps run on timeouts of minutes, so their logic test drives them with `TestClock` and replaces the compositor's idle notifications, UPower's battery, logind and the session lock, with the real `Brightness` reading a temporary backlight folder and a stand-in `touch` command run through the real `ChildProcess`. `IdleMonitor`'s own test checks a short timeout against the real headless sway, and locking is covered by the lock screen's component test.

`Audio`'s test starts its own PipeWire and WirePlumber per test from `tests/fixtures/pipewire.ts`, in a temporary runtime folder under `/tmp` (socket paths stop at 108 bytes), with a pretend speaker, headphones and two microphones from `tests/fixtures/pipewire/pipewire.conf`. Both see no real devices and no session bus, and WirePlumber saves its state in that folder, so the session's own volumes are never touched. Both stop with the test's scope, so a test that times out still stops them. `pw-record` stands in for an app using the microphone. Neither tier can run a camera or a compositor's screencast, so those privacy cases are a logic test on hand-built nodes, and the real ones are a hand check.

`Bluetooth`, `PowerProfiles` and `KeyboardBacklight` take the bus to use with `layerOn`, and `Logind`'s `watchSleepInhibited` takes it directly, so their tests run them on the worker's private D-Bus against stand-in daemons from `tests/fixtures/bluez.ts`, `tests/fixtures/power-profiles.ts`, `tests/fixtures/keyboard-backlight.ts` and `tests/fixtures/logind.ts`, which serve the parts of each daemon's API the shell uses through `exportDBusObject`. Their tests are `.test.tsx` files, even without any UI, so they run in the `ui` project, which has the private D-Bus. Each service and stand-in gets its own connection from `tests/fixtures/dbus.ts`, so closing a stand-in's connection is like its daemon exiting, which the tests use to check each service drops back to unavailable. The connections close with the test's scope, so a test that times out still closes them and gives up its bus names. Neither tier has Bluetooth hardware or a keyboard backlight, and logind can't run privately; power-profiles-daemon moves to the system tier once it exists. The tray's component test replaces `Tray`, so it can make a menu fail to read or a submenu load lazily on cue. `Tray` also takes its bus with `layerOn`, and its own test runs it against a stand-in tray app and another shell's watcher from `tests/fixtures/tray.ts`, since real tray apps need a display and their own toolkits. The app serves an item and a dbusmenu menu and re-registers whenever a watcher starts, as real apps do; the other watcher lists apps by bus name alone, as some watchers do, and doesn't track them leaving. A test that checks a service follows a change keeps one subscription across it, with `tests/fixtures/streams.ts`, since a new subscription reads the latest state on its own. Logic tests cover the state each one builds from BlueZ's objects and the daemon's properties.

`Media` takes its bus with `layerOn` too, and its test runs stand-in players from `tests/fixtures/mpris.ts` on the worker's bus, which play and pause on `PlayPause` like real ones. The clock panel's media tests run the real service on the same bus, against the same stand-ins. Art downloads come from a local HTTP server the test starts.

`@gtkx/cli/vitest-plugin` runs its own stand-in notification daemon on each worker's bus, which holds `org.freedesktop.Notifications`, so `Notifications`' test starts a `dbus-daemon` of its own per test with `ownBus` from `tests/fixtures/dbus.ts`: a minimal config in a temporary folder under `/tmp`, with no services to start on demand, stopped with the test's scope. `Notifications` takes its bus with `layerOn`, and a stand-in app connection calls `Notify`, `CloseNotification` and the rest and watches the signals. The notification center's logic test and the banner and clock panel component tests replace `Notifications` instead, to send notifications on cue and see what the shell tells apps, while the clock panel uses the real `DoNotDisturb` on a temporary state file.

NetworkManager and UPower can't run privately in the local tier, so `Network` and `Battery` have logic tests on hand-built readings (merging and sorting Wi-Fi networks, and reading UPower's display device and connected devices), and the system tier will cover NetworkManager with virtual network devices and UPower with a fake battery. Until then, reading each service's state from the host's real daemons, and its controls, are hand checks. `DarkStyle`'s test runs in the `ui` project, whose GSettings are in memory, so it never changes the session's own style. Never toggle Wi-Fi, wired networking, VPNs, Bluetooth or power profiles, or reboot, power off or log out, from an automated test.

The Quick Settings and privacy pill component tests replace every service they read. NetworkManager and UPower can't run privately, a camera and a screencast can't run in either tier, and each service's own test covers talking to its daemon, so the component tests check what the panel shows for a made-up machine and which control each click calls. That also keeps them from toggling real Wi-Fi, Bluetooth or power.

Checking a real password needs a real account's password, which no tier has. `Authenticator`'s test runs a stand-in helper script, the lock screen's component test replaces `Authenticator`, and unlocking with a real password is a hand check.

### Never tested

- Guarantees GTK, GTKX or Effect already make
- Types and schema declarations
- Screenshots and widget-tree snapshots
- State that nothing shows or uses
- Deleted features

Memory and idle CPU are measured by hand.

### How the local tier runs

Vitest runs two projects:

- **`logic`** runs `src/**/*.test.ts` on plain Node. The services there can import `@gtkx/gi/gdk` and `@gtkx/gi/gio`, which need no display. `@gtkx/gi/gtk` and `@gtkx/gi/adw` open the display as soon as they're imported, so UI code stays out of logic tests.
- **`ui`** runs `src/**/*.test.tsx` and the shell tests in `tests/`, under `@gtkx/cli/vitest-plugin`. The plugin gives each worker its own runtime directory, private D-Bus, headless sway, virtual seat and in-memory GSettings. The project preloads gtk4-layer-shell into the workers, as the shell's launcher must.

Both run with `TZ=UTC` and `LC_ALL=en_US.UTF-8`, so the clock's output is predictable.

Tests of Effect code use `it.effect` from `@effect/vitest`, or `it.live` when they wait on real time, like a timeout on a daemon's reply. Both run the test in a scope that closes when it ends, and pass it Vitest's abort signal, so a test that times out still runs its cleanup. `it.effect` gives the test a `TestClock`, which only moves on `TestClock.adjust`, while file and process I/O stay real. Pure logic, atom and component tests use plain Vitest `test`.

A logic test that needs atoms builds a fresh `AtomRegistry`, and swaps in a service only when the test has a written reason to. Component tests wrap the component in `RegistryProvider` the same way.

Outside `it.effect`, time comes from Effect's live `Clock`, which reads `Date.now()` and waits with `setTimeout`, so Vitest's fake timers move it. In component tests, `findBy` queries advance fake time while they poll. GTK's own timers keep the real clock.

Shell tests build the shell into `.cache/shell-build` and start it as a child process against the worker's sway. They add monitors with sway's `create_output` IPC command, remove them with `output <name> unplug`, and check which outputs' visible workspaces start below a bar, which shows where a bar reserved its space.

## Open questions

- Whether niri can run headless, which would let shell tests run against the real compositor
