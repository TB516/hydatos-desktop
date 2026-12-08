# Hydatos desktop design

This repo holds the desktop shell and the settings app for Hydatos, a bootc image built on freedesktop-sdk that runs niri. The shell provides the bar, menus, panels and other session UI around the compositor.

This document covers what the shell does and why. It's a living document: update it when a decision changes. How the code is built and tested is in [development.md](development.md).

## Names

| Thing               | Name                                    |
| ------------------- | --------------------------------------- |
| OS                  | Hydatos (image `ghcr.io/tb516/hydatos`) |
| This repo           | `hydatos-desktop`                       |
| Shell executable    | `hydatos-shell`                         |
| Settings executable | `hydatos-settings`                      |
| Shell user unit     | `hydatos-shell.service`                 |
| Shell app ID        | `io.github.TB516.HydatosShell`          |
| Settings app ID     | `io.github.TB516.HydatosSettings`       |

The app IDs double as the D-Bus names.

## Principles

**The shell runs anywhere** with a Wayland compositor that supports layer-shell and the standard freedesktop services. It never forces a specific program onto the system: everything it needs is a standard interface, and anything else is optional and hides when it's missing. It has no compositor-specific code.

**The OS picks the implementations.** Hydatos is freedesktop-sdk plus one chosen implementation of each standard: niri as the compositor, the portals, the keyring, the file manager. Those choices can change without changing the shell. Hydatos is one compatible OS, not a requirement.

**Apps reach the desktop through standards.** Almost every app is a Flatpak, so apps see the desktop through portals and freedesktop D-Bus interfaces: notifications, tray icons, xdg-activation. Desktop-wide appearance settings like dark mode, accent color and fonts belong to the OS's settings portal. The settings app writes them wherever that portal reads them. They aren't part of the shell's own settings. Quick Settings' dark style toggle writes the same GNOME `color-scheme` setting the portal reads.

**Scope.** The shell covers the day-to-day desktop UI that runs on standalone Wayland compositors — bar, notifications, media controls, quick settings, launcher, lock screen, idle, polkit prompts and wallpapers — not a full desktop environment like GNOME Shell or Plasma. Background jobs outside that scope are left to the OS or skipped.

**What the shell handles.** The shell handles session jobs its users would expect to configure in the shell, as long as they can be done through standards. Each one is a module the OS can turn off and replace with a separate tool. Everything runs in the one shell process: there are no separate shell daemons.

## Bar

```
[ command menu ]          [ clock ]          [ tray | privacy | quick settings ]
```

- **Left.** A command menu of your own shortcuts, like the custom-command-menu GNOME extension.
- **Center.** A 12-hour clock that follows time zone changes without a restart. Beside it, a crossed-out bell while Do Not Disturb is on, or else a small dot while there are notifications you haven't seen. Clicking it opens a panel with notifications, media controls and Do Not Disturb on the left and the calendar on the right. The calendar always opens on today's month. Clicking its title zooms out from days to months to years, and picking a year or month zooms back in; the arrows and the scroll wheel page through whichever view is showing. Like GNOME's, the date above the calendar turns into a button back to today once you leave today's month.
- **Right.** The tray, then privacy indicators (camera, microphone, screen sharing), then quick settings. Quick settings holds the battery and connected devices' batteries, the volume, microphone and brightness sliders, network, Tailscale, Bluetooth, power profiles, keyboard backlight, dark style, Keep Awake and the power menu.

By default there's one bar, at the top of the first monitor. Wayland has no primary monitor, so the first one the shell sees counts as primary, and the bar moves to the next monitor when that one is unplugged. Settings can put a bar on every monitor, or on monitors named by their connector, like `DP-1`, falling back to the first monitor when none of those is plugged in. The bar sits at the top, or at the bottom when the settings say so, and its menus and panels then open upward. It only takes the keyboard while one of its menus or panels is open, so keyboard shortcuts like Alt+Tab keep working once it closes. No vertical bars, and no workspace indicator or overview button: the compositor's own keybinds cover those.

The bar and wallpapers fade in softly when they first show, rather than snapping on in one frame, unless animations are turned off. The styling follows GNOME Shell's dark theme: a black bar, and menus and panels as rounded cards that slide down out of it, with GNOME's own colors and spacing. Corners round by a few shared radii, from big panels down to rows and pictures, which `style.css` can change, while pills stay fully round. GNOME Shell draws with its own toolkit, which only runs inside its compositor, so the shell rebuilds the look in GTK on top of Adwaita's widgets. The shell is always dark, like GNOME Shell. The accent color follows the system's.

Unlike GNOME Shell, the look can be changed. The shell loads `~/.config/hydatos-shell/style.css` over its own styles and reloads it on save. Its colors are CSS variables, and the main parts have stable class names, both listed in the README. Changing what the bar shows, or where, is a matter for settings, not the stylesheet.

### Command menu

Each entry is an app or a command:

- **An app** is an installed app, given by its app ID. The shell launches it the way GNOME Shell does, so its window gets focus, and apps that start over D-Bus (like Files) or from Flatpak just work.
- **A command** is any command line, like a script or `notify-send`. It gets the same activation token an app would, so a window it opens, like `xdg-open ~/Downloads`, gets focus too.

The entries come from the settings file. The OS can ship its own defaults. Without any, the shell offers Terminal (the system's default terminal) and Files (the default app for folders), so it picks no products itself.

Everything the menu launches runs in its own systemd scope, following systemd's guide for desktop environments. That keeps it running when the shell restarts or crashes, and lists it by name in `systemctl --user`. Scopes are named `app-hydatos-<name>-<random>.scope`, following systemd's guide. The name is the app ID for an app. For a command, it's the program's file name with any `-` replaced, since the guide doesn't allow dashes there.

Failures show as a desktop notification and go to the journal. Nothing is shown inside the menu.

- **Apps** report only failures to launch, like an unknown app ID. How an app exits later is its own business.
- **Commands** also report exiting with an error or being killed, like "Backup failed: exit code 1". The command's output stays in the journal. A command that's really a long-running GUI program belongs in the menu as an app instead. A per-entry option to silence exit errors can come later if it's needed.

### Right side: tray, privacy, quick settings

- **Tray.** `StatusNotifierItem` icons sit directly in the bar (like GNOME's AppIndicator extension), in full color, as round buttons like the bar's others. Apps that mark their icon passive are hidden, and the tray takes no room without icons. Left-click activates (or opens the menu for menu-only apps), right-click opens the app's menu and middle-click runs its secondary action. The menu is a GNOME-dark dropdown like the command menu, with checkmarks for checkbox and radio entries, a dash for mixed ones, dimmed disabled entries and ellipsized long labels. Submenus open in place of their parent, with a bold back row at the top naming the submenu, so the menu never grows sideways. It says "Loading…" while an app is slow, "Menu unavailable" when it doesn't answer, and starts again from the top each time it opens.
- **Privacy indicators.** Hidden when idle. When an app uses the microphone, camera or screen sharing (from PipeWire, through WirePlumber), an orange GNOME-style pill appears with the active symbolic icons. Clicking it opens its own small dropdown that lists each app and what it's using. Quick Settings doesn't repeat it.
- **Quick settings.** Matches GNOME Shell's layout and styling: a top row with one battery capsule (the machine's own battery first, then connected devices that report their charge, lowest first, up to three split by thin dividers and then a "+N" count, each icon and percentage tinted with the warning color at 20% or below and the success color while charging; hidden when there are no batteries), which opens a Batteries drawer listing every battery with its percentage and, where it says something, the time remaining or until full, "Charging", "Low battery" or "Fully charged", and circular Lock and Power buttons, with a Settings button joining them once the settings app exists. The bar button stays minimal: the volume, one network icon shared by Wi-Fi and wired (a connected wired network ahead of Wi-Fi's signal strength; while disconnected, a plugged-in cable connecting or not, or Wi-Fi off or not joined; hidden only without NetworkManager, and never a VPN icon), the machine's own battery (not connected devices') and, always at the end, a power icon. Below are the volume, microphone (whenever there's one) and brightness sliders, each audio slider with a mute toggle and an inline output or input picker, and every slider keeping room for the picker's arrow while any of them shows one, so their tracks end on one line, and a 2-column grid of full-pill quick toggles with monochrome symbolic icons: Wi-Fi, Wired, Bluetooth, VPN, Tailscale, Power Mode, Keyboard (backlight, with a slider in its drawer when it has more than on/off), Dark Style and Keep Awake. Each hides when its hardware or service is missing. Toggles with something to pick are split pills with an arrow that opens an inline drawer; the rest are single pills.
  - **Expandable drawers.** Split pills (left toggles on/off, right arrow expands inline directly below that row, GNOME-style, as a raised borderless card with a circular icon badge header, the item in use on a faint pill with a checkmark at its right end, and a Settings link at the bottom once the settings app exists) handle day-to-day switching for Wi-Fi networks, paired Bluetooth devices, VPNs, audio outputs and inputs, keyboard backlight, power profiles, batteries and the power menu, while first-time pairing and advanced network setup stay in Settings. Picking a new password-protected Wi-Fi network (WPA/WPA2 Personal or WPA3) closes the panel and opens a centered GNOME-style password dialog, which shows an inline error to try again when the password is wrong and forgets the half-made connection when joining fails or is cancelled. New enterprise (802.1X) and WEP networks show greyed out with "Needs Settings". While a drawer is open, the other controls fade so it stands out, and a click anywhere else in the panel, on a faded control or empty space, only closes the drawer.
  - **Power menu.** Suspend runs right away. Restart…, Power Off… and Log Out… close Quick Settings and open GNOME's end-session dialog: a centered card over a dimmed screen (`OVERLAY` layer, exclusive keyboard focus) that counts down 60 seconds before going ahead, with neutral Cancel (focused) and confirm buttons. Cancel or Escape stops it.
  - **Modular tiles.** Every tile implements the same small module contract (availability flag so missing hardware hides automatically, icon/label/subtitle, toggle action, and optional expandable drawer), so optional modules plug in cleanly.
  - **Tailscale.** A split pill with Tailscale's 3×3-dot mark as a bundled monochrome symbolic icon. The shell talks to `tailscaled`'s LocalAPI on its Unix socket (`/run/tailscale/tailscaled.sock`) directly, never running the `tailscale` command, and follows its IPN bus (`watch-ipn-bus`) so it updates the moment anything changes, reconnecting with a backoff of up to 10 seconds when the daemon restarts. The pill shows while `tailscaled` is running and the machine is logged in (not `NoState` or `NeedsLogin`), and the `tailscale` module is on. Its left half turns Tailscale on or off (`WantRunning`), and its subtitle is "Connecting…" while starting, "Needs approval" when waiting on machine authorization, `Exit: <node>` while an exit node is in use (a Mullvad node by its city and country, since its name is a code), the tailnet's display name while up (or "Connected" without one), and nothing while down. The drawer lists this machine and the online devices together under Devices; the exit nodes when the tailnet has any: None, the tailnet's own (online first, offline ones greyed out), and Mullvad's behind one row that opens an indented list of countries, each picking the country's best-ranked online node, plus an Allow LAN access switch while one is in use; and the accounts to switch between when there are two or more. Clicking this machine or a device copies its IPv4 address and shows "Copied" in its place for 1.5 seconds. Long lists scroll after six rows, so a big tailnet can't push the panel past the screen. Only root and `tailscaled`'s operator user may change it, so when a change is refused (403), or the daemon names someone else as its operator, the drawer says to run `sudo tailscale set --operator=$USER`.

### On-screen display and shell actions

- **Shell actions.** Compositor keybinds invoke the running shell via standard `GApplication` actions over D-Bus (`io.github.TB516.HydatosShell`), such as `hydatos-shell volume up`, `hydatos-shell media play-pause` or `hydatos-shell lock`, with no custom IPC socket.
- **OSD.** A compact GNOME-dark pill near the bottom center of the focused monitor (`OVERLAY` layer, click-through, no keyboard focus) that fades out after about 1.5 seconds. Shows for GNOME's standard hardware set: speaker volume/mute, microphone mute, screen brightness and keyboard backlight (when present). Suppressed while Quick Settings is open.

### Notifications

The shell is the session's notification daemon, serving the standard `org.freedesktop.Notifications` interface (version 1.2) that apps and `notify-send` use. It asks for the name without replacing anyone, so while another notification daemon holds it, the request waits and the shell takes over when that daemon exits.

- **Banners.** GNOME-style: a card at the top center of the bar's monitor (`OVERLAY` layer, no keyboard focus), or of the focused monitor while there's no bar, one at a time. It drops in with the bar's menus' short glide and fade, and fades out. The next one waits for the last to fade out, then drops in on its own, while an app updating the shown notification changes it in place. A burst keeps the three newest waiting (shown in arrival order), and critical notifications go ahead of the rest. A banner hides after 4 seconds, or the app's own timeout kept between 2 and 15 seconds, and a thin accent-colored bar along its bottom edge shrinks from both ends toward the middle as that runs out, with no track behind it. The pointer over it pauses both, and an update starts the bar over. Critical notifications, and ones that ask to stay, show until dismissed, with no bar.
- **Cards.** The app's name and how long ago it arrived ("now", "5m", "2h"), a dismiss ×, the picture (the app's image, an image file, or its icon, falling back to its desktop entry's), the summary in bold, the body with bold, italic and underline kept, and up to three action pills. Clicking the card runs the app's default action, when it has one. Critical notifications are edged in the system's warning color.
- **The list.** The clock panel's left column lists notifications newest first, up to 50, with a Do Not Disturb switch and a Clear button below. Banners that time out stay in the list until dismissed or cleared. Transient notifications only ever show as banners. Opening the panel or clearing the list clears the dot on the clock.
- **Do Not Disturb** holds back every banner except critical ones, and notifications still land in the list. It's remembered across restarts in `$XDG_STATE_HOME/hydatos-shell/do-not-disturb.json`, and starts off when that file is missing or unreadable. While the clock panel is open, banners other than critical ones are held back too.

### Media controls

The shell follows media players through the standard MPRIS2 interface (`org.mpris.MediaPlayer2.*` on the session bus) that music players, video players and browsers serve.

- **Cards.** GNOME-style cards above the notifications in the clock panel's left column, one per player, with no seek bar: the track's album art in a rounded square (or the player's icon, or a generic music icon), the title in bold, and the artist and player's name below it, each on one line that ellipsizes. Round previous, play or pause, and next buttons sit on the right, dimmed and unclickable when the player doesn't offer that action. Clicking the art or title brings the player's window up and closes the panel, when the player allows it. Without players, the cards take no room at all.
- **Which players.** Players that say they can't be controlled are left out, like GNOME Shell, and so are stopped ones with no track loaded. Playing players come first, then the most recently played.
- **Album art** comes from the track's `mpris:artUrl`: a local file, an image inside the URL (`data:`), or a web address, downloaded within 5 seconds and up to 2 MB. The last few are kept in memory, so the same art isn't fetched twice. Art that can't be loaded falls back to the player's icon, and won't be retried for that address for a minute.
- **Media keys** (`hydatos-shell media play-pause`, `next`, `previous`) control the first player in that order: the playing one, or else the most recently played. They do nothing without players. The shell follows players from startup, so the keys work before the clock panel has ever opened.

### Lock screen, idle and polkit

- **Lock screen.** Uses Wayland's session-lock protocol (`ext-session-lock-v1`) to cover every monitor with a dark surface (restyleable via `style.css`), or a blurred wallpaper behind a dark scrim (see [Wallpaper](#wallpaper)). The clock and prompt show only on the active monitor: the one the compositor gave the keyboard or last clicked, else the first. The pointer merely passing over another monitor doesn't move it, since the keyboard stays where the compositor put it and keys typed meanwhile would be lost. The others show just the backdrop, and the prompt moves over with what was typed so far. It checks passwords via PAM through a small helper program and the `hydatos-shell` PAM service the OS ships (falling back to the distro's usual service elsewhere). Uses GNOME's **shield → unlock** flow: locked screens show a large centered clock and date; pressing a key or clicking reveals the user's account picture (or initials), full name and an empty password box, so that first key only wakes it (Escape returns to the shield, and Escape, bare modifiers, the volume, brightness and media keys, and shortcut chords with Ctrl, Alt or Super leave it up). A wrong password shows an inline error under the box, in a line kept free for it so nothing above moves, and puts the keyboard back in it. Locks on `logind`'s `Lock` and `PrepareForSleep` signals, and re-locks if the shell restarts while locked.
- **Idle.** Uses `ext-idle-notify-v1` with separate AC and battery defaults: on battery, dim at 3 min → lock and screen off at 5 min → suspend at 15 min; on AC / desktop, dim at 4 min → lock and screen off at 5 min → no auto-suspend by default. Dimming lowers the backlight to 20% (never brightening a dimmer screen) and skips when there is no backlight; input puts the brightness back, unless it was changed while dimmed. Switching between AC and battery starts the idle time over. Suspending waits while an app holds a systemd-logind `sleep` inhibitor (from `BlockInhibited`), then for one more minute after the last one goes, starting that minute over if one comes back. Wayland video/media inhibitors suppress idle automatically, and Quick Settings' Keep Awake toggle holds off every idle step until it's turned off or the shell restarts.
- **Polkit prompts.** Runs a Polkit authentication agent inside the shell process. Opens a centered GNOME-dark modal card on the focused monitor (`OVERLAY` layer, dimmed backdrop, exclusive keyboard focus) with "Authentication Required", polkit's message, the user's avatar and name, shown the same way as on the lock screen (selector only when multiple admin users exist), focused password input with inline retry errors, and Cancel / Authenticate buttons. Concurrent requests queue cleanly one after another.

### Login screen

`hydatos-shell greeter` is a [greetd](https://sr.ht/~kennylevinsen/greetd/) greeter with the lock screen's look, so logging in and unlocking read the same. It runs in place of the shell, inside a compositor greetd starts, with none of the session's modules: only greetd, the users and sessions to pick from, the OS's settings for the wallpaper, the clock, logind for power, and the monitors.

- **Surfaces.** A full-screen layer-shell window on the `OVERLAY` layer covers every monitor, ignoring reserved space, with the OS's lock screen wallpaper (from `/etc/xdg/hydatos-shell/settings.jsonc`) blurred behind the scrim. The login shows only on the active monitor, picked like the lock screen's (by click or keyboard focus, not the pointer passing over), and only that window asks for the keyboard to itself, so the compositor moves it along.
- **Users.** Listed from AccountsService (`ListCachedUsers`, with each account's full name and picture) and `systemd-homed` (`ListHomes` and each home's JSON user record, keeping regular accounts, with the `avatar` from its blob folder, which stays readable while the home is encrypted) together, leaving out system accounts and the `greeter` account itself. Someone both list shows once, with the full name from whichever has one and homed's avatar first. When neither lists anybody, from `/etc/passwd`: accounts with UIDs 1000 to 60000 and a login shell, leaving out `nobody` and `greeter`. A missing service never stops the greeter, and it never starts one.
- **Pictures.** Each user's picture is the first that loads of: the path their account lists, AccountsService's icon (`/var/lib/AccountsService/icons/<user>`), homed's blob avatar (`/var/cache/systemd/home/<user>/avatar`), and `~/.face` for the running user, else their initials.
- **Flow.** One user goes straight to their password; several get a centered picker, its rows floating on the scrim like GDM's, with "Not listed?" at the bottom to type a username, and picking one starts the login. A round "Switch user" back button in the top left corner, mirroring the power menu in the top right, shows while logging in or typing a username, and it and Escape go back to the picker, even with just one user. No users found means typing a username, with no back button there, though "Switch user" during a login still returns to it to fix a typo. greetd's PAM prompts show as they come: a hidden entry for `secret`, a plain one for `visible`, `info` messages under the entry and `error` messages as the error text, each answered on its own so PAM moves on. A PAM `error` message clears once PAM moves on to an `info` one. A wrong password shows the lock screen's soft white error text, in the same reserved line under the entry, and starts a fresh login for the same user. Escape and "Switch user" work while greetd is still answering, like on a slow PAM module: the greeter closes its connection, which drops the login, and a second Enter while waiting is ignored. Once logged in, the greeter asks greetd to start the picked session, fades every monitor to black (`--hydatos-transition-bg`) over 150ms, so the session's first frame follows without a hard cut, and exits. With animations turned off it exits straight away.
- **Sessions.** Read from `/usr/share/wayland-sessions/*.desktop`, skipping `Hidden` and `NoDisplay` entries and those whose `TryExec` program isn't installed. `Exec` is split into arguments like a shell would, then field codes are removed from each, so quoted arguments keep their spaces. They run under `systemd-cat`, named by the entry's file name (like `niri`), when it's installed, so what a session's wrapper prints goes to the journal rather than the console behind the login screen. They start with `XDG_SESSION_TYPE=wayland`, `XDG_SESSION_DESKTOP` set to the entry's name and `XDG_CURRENT_DESKTOP` from its `DesktopNames`, like GDM. The picker is a round gear button in the bottom right corner, like GDM's, its tooltip naming the chosen session, shown only when more than one session is installed, so with one session the bottom of the screen stays empty. The greeter remembers the session each user last started in `$XDG_STATE_HOME/hydatos-shell/greeter.json` and picks it again for them, else the session anyone last started, else the first, skipping remembered sessions no longer installed. A session picked by hand wins. A state file that can't be read or written is logged and never stops a login.
- **Top bar.** The date and time centered at the top, and a round power button at the top right whose menu offers Suspend, which runs right away, and Restart… and Power Off…, which ask in a centered dialog first.

### Wallpaper

A built-in module draws a wallpaper on every monitor: an image or a solid color, set per monitor by connector name with a default for the rest. Each monitor's wallpaper is a layer-shell window on the background layer, covering the whole monitor including the bar's reserved space, and never taking the keyboard. Its namespace is `hydatos-wallpaper`, so niri can show it within the overview's backdrop with a `place-within-backdrop` layer rule. Images decode in the background, so the dark backdrop and the bar show straight away and the image crossfades in over 500ms once it's loaded, as does a changed wallpaper. A wallpaper changed again before it loaded never shows. An image that's missing or can't be decoded leaves the dark lock background (`--hydatos-lock-bg`) and logs a warning. The built-in default is a plain dark color.

The lock screen shows each monitor's desktop wallpaper blurred and behind a dark scrim (`.hydatos-lock-scrim`), so the clock and the password prompt stay readable over a bright one. `wallpaper.lockScreen` puts one wallpaper on every lock surface instead, even with the wallpaper module off, and `null` keeps the plain dark background. With the module off and no lock screen wallpaper, or with the built-in default (`null`), both the desktop and lock screen stay plain, so `--hydatos-lock-bg` colors them.

## Launcher

The launcher is a search card in the same GNOME dark card style as the menus, opened by a compositor keybind calling a shell action (`hydatos-shell launcher toggle`). It floats on a transparent full-screen `OVERLAY` layer surface with no dimming, centered across and hanging 20% down from the top, so the search entry stays put while the results below it grow and shrink as you type. Leaving its layer-shell output unset lets the compositor open it on the focused monitor; it takes exclusive keyboard focus while open and closes on Escape or a click outside the card. It rolls down open and back up shut like Quick Settings' drawers, with the same timing. It fades in as it opens, but stays solid until it's rolled shut rather than fading as it goes, so the roll up stays visible. As you type the card eases to the new results' height, "No matching apps" included, rather than jumping. The selection highlight eases between rows too.

The command menu stays on the left of the bar for curated shortcuts and commands. The launcher has no command runner, neither by default nor as a built-in provider.

- **Empty state.** Before you type, it lists every app by frecency (how often and how lately you launched it), then by name. There are no manual pins: launches are counted automatically in `$XDG_STATE_HOME/hydatos-shell/app-usage.json`, and each count halves every 14 days, so apps you use now rise and ones you stopped using sink.
- **App search.** Installed apps are re-read each time it opens, so new and removed apps show up without restarting the shell. They're searched with fuzzy matching over the name, generic name, keywords, desktop ID and description, with the name counting most and frecency breaking near-ties. The matched letters of each name are highlighted in the accent color. Apps are launched through the shell's own launch path so they still get systemd scopes, activation tokens and failure notifications.
- **Keyboard.** The search entry keeps focus throughout: ↓/↑, Tab/Shift+Tab and Ctrl+N/Ctrl+P move the selection, typing selects the best match again, and Enter launches the selected app.
- **Result layout.** A flat list, with apps always at the top. If slower results from external providers arrive later, they append below without stealing selection.
- **Providers (later).** External app providers are parked for now, with the planned direction being `org.gnome.Shell.SearchProvider2` over D-Bus (opt-in per provider in settings, matching Flatpak's `DefaultDisabled=true`) plus a standalone provider API for non-app providers like timers. One known limit of `SearchProvider2` on Wayland: `ActivateResult` and `LaunchSearch` pass a timestamp rather than an `xdg-activation` token, so raising an already-open window may mark it urgent instead of focusing it.

## Settings

The shell's own settings live in `~/.config/hydatos-shell/settings.jsonc`, a JSON file that allows comments. Automatic state such as app usage counts and Do Not Disturb lives in `$XDG_STATE_HOME/hydatos-shell/`.

- **One file,** next to `style.css`. It gets split only if it grows too big.
- **Three layers.** Built-in defaults, then the OS's defaults in `/etc/xdg/hydatos-shell/settings.jsonc` (the first found in XDG's config folders), then the user's file. Objects merge key by key at every level, while lists and other values, `null` included, replace what's below. So setting `idle.ac.lockAfterSeconds` keeps the OS's battery timeouts and screen off command, `"screenOffCommand": null` turns the OS's command off, and `commands` replaces the OS's whole list, even with `[]`. A wallpaper is an image or a color, so each one replaces the one below as a whole, and `wallpaper.monitors` merges by connector.
- **Built-in defaults** pick no products.
- **Every field is optional,** and a key the shell doesn't know is a mistake, so a typo never goes unnoticed. `$schema` is allowed, for editors.
- **Changes apply on save,** including creating and deleting the file. Deleting it goes back to the OS's and built-in defaults. A broken file shows a notification with the line and column, or each wrong field and why, logs it to the journal, and the shell keeps the last working settings. A broken OS file is skipped, leaving the built-in defaults under the user's file. The OS's file is read once, at startup.
- **The settings app writes the file in place** so your comments and layout survive. The shell itself only reads the file.
- **A JSON Schema ships with the shell,** as `/usr/lib/hydatos-shell/settings.schema.json`, so an editor can autocomplete and check the file.

Version 1 has six sections:

| Key                                                                                           | Values                                                                                                                                    | Default                                    |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `bar.edge`                                                                                    | `"top"` or `"bottom"`                                                                                                                     | `"top"`                                    |
| `bar.monitors`                                                                                | `"first"`, `"all"`, or connector names like `["DP-1"]`, in order                                                                          | `"first"`                                  |
| `commands`                                                                                    | Command menu entries: a `label`, an optional `icon` (an app's own by default), and an `app` ID or a `command` list                        | The system's default Terminal and Files    |
| `audio.volumeStep`                                                                            | Percent per volume key press, 1 to 25                                                                                                     | `5`                                        |
| `audio.maxVolume`                                                                             | The loudest the keys and slider go, in percent, 100 to 150. Lowering it turns a louder volume down                                        | `100`                                      |
| `idle.battery`, `idle.ac`                                                                     | `dimAfterSeconds`, `lockAfterSeconds` and `suspendAfterSeconds`: whole seconds of no input, or `null` to skip the step                    | Battery 180, 300, 900; AC 240, 300, `null` |
| `idle.screenOffCommand`                                                                       | A command list that turns the screens off after locking, or `null`                                                                        | `null`                                     |
| `modules.lockScreen`, `idle`, `polkit`, `notifications`, `launcher`, `wallpaper`, `tailscale` | Whether each module runs                                                                                                                  | All `true`                                 |
| `wallpaper.default`                                                                           | An image (`path`, absolute or starting with `~/`, and `fit`: `"cover"`, `"contain"` or `"fill"`), a hex `color`, or `null` for plain dark | `null`                                     |
| `wallpaper.monitors`                                                                          | Wallpapers by connector name                                                                                                              | `{}`                                       |
| `wallpaper.lockScreen`                                                                        | One wallpaper for every lock surface, or `null` for the plain background                                                                  | Each monitor's desktop wallpaper           |

Times are whole seconds, since that's what people set. Each idle step that's on has to come no earlier than the one before it that's on, checked after merging, so a user's lock step can't land before the OS's dim step. With dimming off, the first step on starts the idle timer. With the lock screen module off, the lock step only turns the screens off. Turning a module off stops it right away: its windows close, its keybind action does nothing, and its controls leave the bar. The clock panel keeps the media controls and calendar without the notifications module, and the shell still sends its own notifications to whichever daemon is running.

## Session jobs

What the shell does around the bar, and what it leaves to others:

| Job                                             | Who handles it                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Media keys (volume, brightness, play and pause) | The compositor's keybinds call the shell's actions, like `hydatos-shell volume up`. The shell makes the change and shows the on-screen display. The shell never grabs keys itself.                                                                                                                           |
| Lock screen                                     | A shell module. It covers the screens with Wayland's session-lock protocol, checks the password through PAM, and locks on logind's lock signal. If the shell crashes while locked, the session stays locked, and the restarted shell locks again.                                                            |
| Idle                                            | A shell module. After the timeouts in settings it dims, locks, turns the screens off, then sleeps. Turning screens off has no common standard, so it runs a command the OS configures, like niri's `power-off-monitors` action, and skips that step if none is set. Apps that play video keep the screen on. |
| Polkit password prompts                         | A shell module                                                                                                                                                                                                                                                                                               |
| Notifications                                   | A shell module                                                                                                                                                                                                                                                                                               |
| Wallpapers                                      | A shell module                                                                                                                                                                                                                                                                                               |
| Lid, power button, suspend, critical battery    | logind and UPower                                                                                                                                                                                                                                                                                            |
| Secrets, portals                                | Whatever the OS picks                                                                                                                                                                                                                                                                                        |

Skipped for now, and open to coming back: night light, which has no library the shell can use; automounting drives; and the low disk space warning.

## Dependencies and optional modules

Required: GTK, libadwaita, gtk4-layer-shell, a systemd user session, and the standard freedesktop D-Bus services. System services (WirePlumber, NetworkManager, UPower, Polkit, BlueZ, logind, power-profiles-daemon, tailscaled) are detected at runtime, and each part of the UI hides when its service or hardware is missing.

Some features are built-in modules that a setting turns on or off:

- lock screen
- idle
- polkit prompts
- notifications
- launcher
- wallpaper
- tailscale
- bootc update indicator _(planned)_
- calendar events from Evolution Data Server _(planned)_
- system stats _(planned)_

These modules mark where an extension system would go, if one is ever needed.

## Planned

- Launcher providers (`SearchProvider2` and standalone providers)
- Dock (parked; the launcher's frecency order covers favorite apps meanwhile)
- The settings app (`hydatos-settings`)
- Optional modules: system stats, bootc update indicator, calendar events
- An extension system, only if the optional modules outgrow on/off settings
