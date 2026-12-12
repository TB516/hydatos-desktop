# Hydatos desktop design

This repo holds the desktop shell for Hydatos, a bootc image built on freedesktop-sdk that runs niri. The shell provides the bar, menus, panels and other session UI around the compositor. A settings app, `hydatos-settings`, is planned but isn't in the repo yet.

This document covers how the shell should feel and the decisions behind it, each with its reason. The code and tests are the record of exact behavior, and the README covers how to use it. It's a living document: update it when a decision changes. What's next is in [roadmap.md](roadmap.md), and how the code is built and tested is in [development.md](development.md).

## Names

| Thing                         | Name                                    |
| ----------------------------- | --------------------------------------- |
| OS                            | Hydatos (image `ghcr.io/tb516/hydatos`) |
| This repo                     | `hydatos-desktop`                       |
| Shell executable              | `hydatos-shell`                         |
| Shell user unit               | `hydatos-shell.service`                 |
| Shell app ID                  | `io.github.TB516.HydatosShell`          |
| Settings executable (planned) | `hydatos-settings`                      |
| Settings app ID (planned)     | `io.github.TB516.HydatosSettings`       |

The app IDs double as the D-Bus names.

## Principles

**The shell runs anywhere** with a Wayland compositor that supports layer-shell and the standard freedesktop services. It never forces a specific program onto the system: everything it needs is a standard interface, and anything else is optional and hides when it's missing. It has no compositor-specific code.

**The OS picks the implementations.** Hydatos is freedesktop-sdk plus one chosen implementation of each standard: niri as the compositor, the portals, the keyring, the file manager. Those choices can change without changing the shell. Hydatos is one compatible OS, not a requirement.

**Apps reach the desktop through standards.** Almost every app is a Flatpak, so apps see the desktop through portals and freedesktop D-Bus interfaces: notifications, tray icons, xdg-activation. Desktop-wide appearance settings like dark mode, accent color and fonts belong to the OS's settings portal, not the shell's own settings. Quick settings' dark style toggle writes the same GNOME `color-scheme` setting the portal reads.

**Scope.** The shell covers the day-to-day desktop UI that runs on standalone Wayland compositors — bar, notifications, media controls, quick settings, launcher, lock screen, idle, polkit prompts and wallpapers — not a full desktop environment like GNOME Shell or Plasma. Background jobs outside that scope are left to the OS or skipped.

**Session jobs belong in the shell** when its users would expect to configure them there, as long as they can be done through standards. Most are modules the OS can turn off and replace with a separate tool. Everything runs in the one shell process: there are no separate shell daemons.

## Look and feel

The shell looks like GNOME Shell's dark theme: a black bar, and menus and panels as rounded cards that slide out of it, with GNOME's colors and spacing. GNOME Shell draws with its own toolkit, which only runs inside its compositor, so the shell rebuilds the look in GTK on top of Adwaita's widgets. Like GNOME Shell, it's always dark, and the accent color follows the system's. Things fade and glide in softly rather than snapping on, and at login the bar and wallpapers fade in together. With animations turned off, everything happens straight away.

Unlike GNOME Shell, the look can be changed. The shell loads `~/.config/hydatos-shell/style.css` over its own styles and reloads it on save. Its colors, corner radii and shadows are CSS variables, and the main parts have stable class names, both listed in the README. What the bar shows, and where, is set through settings, not the stylesheet.

## The parts

**Bar.** One bar by default, at the top of the first monitor; settings can move it to the bottom or put one on more monitors. It only takes the keyboard while one of its menus is open, so compositor shortcuts keep working. There's no workspace indicator or overview button, since the compositor's own keybinds cover those.

```
[ command menu | update ]          [ clock ]          [ tray | privacy | quick settings ]
```

The update pill is always part of the bar, with no setting to turn it off, and stays hidden until bootc has staged an OS update for the next boot. The clock opens a panel with notifications, media controls and Do Not Disturb beside a calendar. The privacy pill shows while an app uses the microphone, camera or screen.

**Tray.** StatusNotifierItem icons sit directly in the bar, in full color, like GNOME's AppIndicator extension. Submenus open in place of their parent, so the menu never grows sideways.

**Command menu.** A curated menu of your own apps and commands, like the custom-command-menu GNOME extension, set in the settings file. The built-in defaults are the system's default terminal and file manager, so the shell picks no products itself. Everything it launches runs in its own systemd scope, following systemd's guide for desktop environments, so it survives a shell restart and shows by name in `systemctl --user`. Failures show as notifications rather than inside the menu.

**Quick settings.** GNOME Shell's layout: batteries, Lock and the power menu on top, then sliders, then a grid of toggle pills. Split pills open inline drawers for day-to-day switching, like picking a Wi-Fi network or audio output, while first-time setup like Bluetooth pairing or enterprise Wi-Fi stays in the settings app. Every tile hides when its hardware or service is missing, so the same panel fits a desktop and a laptop.

**Notifications, media controls and the OSD.** The shell is the session's notification daemon, showing GNOME-style banners one at a time and keeping every notification except transient ones in the clock panel. It takes the name without replacing another daemon, so it never fights one the OS chose. Media controls follow any MPRIS player, and the on-screen display shows volume, microphone, brightness and keyboard backlight changes like GNOME's.

**Shell actions.** Compositor keybinds run `hydatos-shell` subcommands like `volume up` or `lock`, which call `GApplication` actions on the running shell over D-Bus. The shell never grabs keys itself and has no custom IPC, so any compositor's keybinds work.

**Lock screen.** Uses Wayland's session-lock protocol to cover every monitor, with the wallpaper blurred behind a dark scrim, and checks passwords through PAM. It follows GNOME's shield-then-unlock flow: a big clock first, then the password prompt after a key or click, so that first key only wakes it. The prompt stays on the monitor that has the keyboard rather than following the pointer, since keys typed while it moved would be lost. With session-lock, a crash keeps the session locked rather than exposing it, and the restarted shell locks again.

**Idle.** Dims, locks and turns the screens off, then suspends, after timeouts set separately for battery and AC. Turning screens off has no common standard, so it runs a command the OS configures. Apps playing video, and Quick settings' Keep Awake toggle, hold it off.

**Polkit prompts.** A polkit agent inside the shell shows a GNOME-style password dialog, so no separate agent needs to run.

**Login screen.** `hydatos-shell greeter` is a greetd greeter with the lock screen's look, so logging in and unlocking read the same. It runs in place of the shell, with none of the session's modules.

**Wallpaper.** A built-in module draws an image or color on every monitor, set per monitor with a default for the rest. The built-in default is plain dark, so the shell ships no picture of its own.

**Launcher.** A search card opened by a keybind. It has no command runner, since the command menu covers curated commands. Before you type it lists apps by frecency (how often and how lately you launched them) instead of manual pins, so there's nothing to maintain. Apps launch the same way as from the command menu, so they get the same scopes and failure notifications. Search providers come later.

## Settings

The shell's settings live in one commented JSON file, `~/.config/hydatos-shell/settings.jsonc`, next to `style.css`. The settings table is in the README.

- **Three layers.** Built-in defaults, then the OS's file in `/etc/xdg/hydatos-shell/`, then the user's. Objects merge key by key and everything else replaces, so a user can change one value without copying the OS's whole section. Built-in defaults pick no products.
- **A typo is an error.** Every field is optional, but a key the shell doesn't know is rejected, so a mistake never goes unnoticed. A broken file shows a notification saying where, and the shell keeps the last working settings.
- **Changes apply on save,** with no restart.
- **The settings app will edit the file in place,** so comments and layout survive. The shell itself only reads it.
- **A JSON Schema ships with the shell,** so editors can autocomplete and check the file.
- **Automatic state stays apart from settings.** App usage and Do Not Disturb live in `$XDG_STATE_HOME/hydatos-shell/`, not the settings file.

## Session jobs

| Job                                          | Who handles it                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Media keys (volume, brightness, media)       | The compositor's keybinds call the shell's actions; the shell makes the change and shows the OSD |
| Lock screen, idle, polkit prompts            | Shell modules                                                                                    |
| Notifications, wallpapers                    | Shell modules                                                                                    |
| OS update indicator                          | The shell, following bootc's units through systemd                                               |
| Lid, power button, suspend, critical battery | logind and UPower                                                                                |
| Secrets, portals                             | Whatever the OS picks                                                                            |

Skipped for now, and open to coming back: automounting drives and the low disk space warning.

## Dependencies and modules

Required: GTK, libadwaita, gtk4-layer-shell, a systemd user session, and the standard freedesktop D-Bus services. System services (WirePlumber, NetworkManager, UPower, Polkit, BlueZ, logind, power-profiles-daemon, tailscaled) are detected at runtime, and each part of the UI hides when its service or hardware is missing.

These built-in modules can each be turned off in settings, to use another tool instead: lock screen, idle, polkit prompts, notifications, launcher, wallpaper and Tailscale. Turning one off stops it right away. With notifications off, the shell still sends its own notifications to whichever daemon is running. They mark where an extension system would go, if one is ever needed.
