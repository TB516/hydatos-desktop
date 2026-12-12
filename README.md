# Hydatos Desktop

The desktop shell for Hydatos: a bar at the top of your screen, with a menu of your own commands on the left, a clock with your notifications, media controls, Do Not Disturb and a calendar in the middle, and quick settings on the right for sound and microphone, brightness, Wi-Fi, wired and VPN networking, Tailscale, Bluetooth, the keyboard backlight, dark style, keeping the screen awake, your battery and your connected devices' batteries, and power. It looks like GNOME Shell, but you can restyle it.

## Launch apps

The app launcher opens from a keyboard shortcut. Bind a key in your compositor to `hydatos-shell launcher toggle`, for example in niri:

```kdl
binds {
    Mod+Space { spawn "hydatos-shell" "launcher" "toggle"; }
}
```

Start typing to find an app by its name, what kind of app it is or its keywords. ↑ and ↓ (or Tab) pick a different app and Enter starts it. Escape, or a click outside the launcher, closes it. Before you type, it lists the apps you've used most, and most lately, first. It learns this from what you start, with nothing to set up.

## Keyboard shortcuts

The shell doesn't take over any keys itself. Bind them in your compositor to these commands, which the running shell carries out, showing each change on screen:

| Command                                                | What it does                                |
| ------------------------------------------------------ | ------------------------------------------- |
| `hydatos-shell launcher toggle`                        | Opens or closes the app launcher            |
| `hydatos-shell lock`                                   | Locks the screen                            |
| `hydatos-shell volume up`, `down` or `mute`            | Changes the volume, or mutes and unmutes it |
| `hydatos-shell mic mute`                               | Mutes or unmutes the microphone             |
| `hydatos-shell brightness up` or `down`                | Changes the screen brightness               |
| `hydatos-shell media play-pause`, `next` or `previous` | Controls the music or video that's playing  |

For example, in niri:

```kdl
binds {
    XF86AudioRaiseVolume allow-when-locked=true { spawn "hydatos-shell" "volume" "up"; }
    XF86AudioPlay allow-when-locked=true { spawn "hydatos-shell" "media" "play-pause"; }
    Super+Alt+L { spawn "hydatos-shell" "lock"; }
}
```

## Set a wallpaper

The shell draws a wallpaper behind your windows on every monitor, a plain dark color until you pick one under `wallpaper` in your [settings](#change-settings). The lock screen shows the same wallpaper, dimmed so the clock stays readable, unless you give it its own.

<!-- prettier-ignore -->
```jsonc
{
  "wallpaper": {
    // Every monitor without its own wallpaper.
    "default": { "path": "~/Pictures/mountains.jpg" },
    // Monitors by name, from `niri msg outputs`.
    "monitors": {
      "HDMI-A-1": { "path": "~/Pictures/city.png", "fit": "contain" },
      "eDP-1": { "color": "#1e1e2e" }
    },
    // Left out, each monitor shows its own wallpaper. null keeps the lock screen plain.
    "lockScreen": { "path": "~/Pictures/forest.jpg" }
  }
}
```

A wallpaper is either an image `path` or a hex `color`, like `"#1e1e2e"`. `fit` picks how an image fills a screen of a different shape: `"cover"` (the default) fills it and crops the edges, `"contain"` shows the whole image with bars, and `"fill"` stretches it. If the image is missing or can't be read, the monitor shows the plain dark color and the journal says why.

In niri, this layer rule also shows the wallpaper in the overview, behind your workspaces:

```kdl
layer-rule {
    match namespace="^hydatos-wallpaper$"
    place-within-backdrop true
}
```

To use another wallpaper tool instead, turn the shell's off with `"modules": { "wallpaper": false }`.

## Control Tailscale

When [Tailscale](https://tailscale.com) is installed and logged in, quick settings shows a Tailscale toggle that turns it on and off. Its arrow opens a menu with this computer's Tailscale address and your other online devices (click one to copy its address), the exit node to send your traffic through, with your tailnet's own exit nodes and Mullvad's by country, whether to keep reaching your local network while using one, and your other Tailscale accounts to switch to.

Tailscale only lets root and one chosen user change it. If the menu says so, run this once to make that you:

```sh
sudo tailscale set --operator=$USER
```

To hide the toggle, set `"modules": { "tailscale": false }`.

## Log in

`hydatos-shell greeter` is a login screen for [greetd](https://sr.ht/~kennylevinsen/greetd/) with the lock screen's look: your OS's wallpaper, blurred and dimmed, with the date and time at the top and a power menu in the top right corner. With only one person on the computer, it goes straight to their password. With several, it lists them to pick from. Escape or the "Switch user" back button in the top left corner goes back to that list, even with one person on it, where "Not listed?" lets you type a username instead. When more than one desktop session is installed, a gear button in the bottom right corner picks which one starts. It remembers the session each person last started and picks it for them next time. With several monitors, the login shows on the one you last clicked or that has the keyboard, and the others show just the wallpaper.

The greeter needs a Wayland compositor that supports layer-shell to run in, such as niri or sway, which should exit once the greeter does. For example, with sway, greetd's `/etc/greetd/config.toml`:

```toml
[default_session]
command = "sway --config /etc/greetd/sway-config"
user = "greeter"
```

and `/etc/greetd/sway-config`:

```
exec "hydatos-shell greeter; swaymsg exit"
```

It reads the wallpaper from your OS's settings in `/etc/xdg/hydatos-shell/settings.jsonc`, the same way as the [lock screen](#set-a-wallpaper), and the people to list from AccountsService and `systemd-homed`, or `/etc/passwd` without either. It doesn't read a stylesheet, so it always has the default look.

## Change settings

The shell reads its settings from `~/.config/hydatos-shell/settings.jsonc`, a JSON file that allows `//` comments. Create the file and put in only what you want to change; everything you leave out keeps its default, or the one your OS ships. The shell applies the file every time you save it, and deleting it goes back to the defaults. If something in the file is wrong, the shell shows a notification saying where, like the line and column or the setting's name, and keeps your last working settings until you fix it.

For example, a bar at the bottom of two monitors, your own command menu, bigger volume steps and a later suspend on battery:

<!-- prettier-ignore -->
```jsonc
{
  // Lets your editor suggest and check settings as you type.
  "$schema": "file:///usr/lib/hydatos-shell/settings.schema.json",
  "bar": { "edge": "bottom", "monitors": ["DP-1", "eDP-1"] },
  "commands": [
    { "label": "Files", "app": "org.gnome.Nautilus" },
    {
      "label": "Restart audio",
      "icon": "audio-speakers-symbolic",
      "command": ["systemctl", "--user", "restart", "pipewire"]
    }
  ],
  "audio": { "volumeStep": 10, "maxVolume": 120 },
  "idle": {
    "battery": { "suspendAfterSeconds": 1800 },
    "screenOffCommand": ["niri", "msg", "action", "power-off-monitors"]
  }
}
```

| Setting                 | What it does                                                                                                                                                                                                                | Default                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `bar.edge`              | Puts the bar at the `"top"` or `"bottom"` of the screen                                                                                                                                                                     | `"top"`                                          |
| `bar.monitors`          | `"first"` for one bar on the first monitor, `"all"` for a bar on every monitor, or a list of monitor names like `["DP-1"]`. If none of the named monitors is plugged in, the first monitor gets the bar                     | `"first"`                                        |
| `commands`              | The command menu's entries, in order. Each has a `label`, an optional `icon` name (an app shows its own icon without one), and either the `app` ID of an installed app or a `command` to run, as a list of words            | Your system's default Terminal and Files         |
| `audio.volumeStep`      | How far one press of a volume key goes, in percent (1 to 25)                                                                                                                                                                | `5`                                              |
| `audio.maxVolume`       | How loud the volume keys and slider go, in percent (100 to 150). Above 100 makes quiet sound louder, but can distort it. Lowering it turns a louder volume down to it                                                       | `100`                                            |
| `idle.battery`          | How many seconds without input before the screen dims (`dimAfterSeconds`), locks and turns off (`lockAfterSeconds`) and the computer suspends (`suspendAfterSeconds`), on battery. `null` skips a step                      | Dim after 180, lock after 300, suspend after 900 |
| `idle.ac`               | The same, while plugged in                                                                                                                                                                                                  | Dim after 240, lock after 300, never suspend     |
| `idle.screenOffCommand` | A command that turns the screens off after locking, like niri's `["niri", "msg", "action", "power-off-monitors"]`, or `null`                                                                                                | Your OS's, or none                               |
| `modules`               | Turns parts of the shell off, to use another tool instead: `lockScreen`, `idle`, `polkit` (password prompts), `notifications`, `launcher`, `wallpaper` and `tailscale` (the Tailscale quick toggle), each `true` or `false` | All on                                           |
| `wallpaper.default`     | The wallpaper on every monitor without its own: an image `path` with an optional `fit`, a hex `color`, or `null` for the plain dark background. See [Set a wallpaper](#set-a-wallpaper)                                     | Plain dark (`null`)                              |
| `wallpaper.monitors`    | Wallpapers for single monitors, by monitor name, like `{ "DP-1": { "path": "~/Pictures/left.png" } }`                                                                                                                       | None                                             |
| `wallpaper.lockScreen`  | The lock screen's wallpaper on every monitor, or `null` for the plain dark background                                                                                                                                       | Each monitor's own wallpaper                     |

Each idle step has to come no earlier than the one before it, so a lock after 60 seconds needs dimming at 60 seconds or sooner, or turned off with `null`. Changing a list, like `commands`, replaces your OS's whole list, while changing one setting inside an object, like `idle.ac.suspendAfterSeconds`, keeps the rest. A wallpaper replaces your OS's as a whole, so a `color` can take the place of its image, and `wallpaper.monitors` keeps your OS's wallpapers for monitors you don't name. To find your monitors' names, run `niri msg outputs`, or your compositor's equivalent.

## Customize the look

The shell reads your own stylesheet from `~/.config/hydatos-shell/style.css`. Create the file and the shell picks it up right away, and again every time you save it. Delete the file to go back to the default look.

The simplest change is a color, how round the corners are or how deep the shadows are. Set any of these on `:root`:

| Variable                    | What it sets                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `--hydatos-bar-bg`          | The bar's background                                                                 |
| `--hydatos-bar-fg`          | The bar's text and icons                                                             |
| `--hydatos-card-bg`         | Menus, panels, the launcher, notification banners, OSD and dialogs                   |
| `--hydatos-card-fg`         | Text in menus, panels, OSD and dialogs                                               |
| `--hydatos-card-border`     | The edge around menus, panels and inputs                                             |
| `--hydatos-row-hover-bg`    | A hovered menu row or button                                                         |
| `--hydatos-dim-fg`          | Quieter text, like weekdays and hints                                                |
| `--hydatos-lock-bg`         | The lock screen background, and behind wallpapers that can't be shown                |
| `--hydatos-error-fg`        | Error text in authentication dialogs, like Polkit's (not the lock screen)            |
| `--hydatos-privacy-bg`      | The privacy pill, shown while an app uses the microphone, camera or screen           |
| `--hydatos-radius-panel`    | The corners of big panels: the launcher, Quick Settings and the clock panel (`30px`) |
| `--hydatos-radius-drawer`   | The corners of Quick Settings' drawers (`24px`)                                      |
| `--hydatos-radius-menu`     | The corners of the bar's menus (`20px`)                                              |
| `--hydatos-radius-card`     | The corners of notifications, the media card and dialogs (`18px`)                    |
| `--hydatos-radius-row`      | The corners of rows, inputs and dialog buttons in menus, panels and dialogs (`12px`) |
| `--hydatos-radius-image`    | The corners of album art and notification pictures (`8px`)                           |
| `--hydatos-shadow-menu`     | The shadow under the bar's menus                                                     |
| `--hydatos-shadow-floating` | The shadow under notification banners and the OSD                                    |
| `--hydatos-shadow-dialog`   | The shadow under the launcher and dialogs                                            |

For example, a dark blue bar with softer menus:

```css
:root {
  --hydatos-bar-bg: #0b1a33;
  --hydatos-card-bg: #1e2a40;
  --hydatos-card-border: #2c3a55;
  --hydatos-row-hover-bg: #2c3a55;
}
```

The highlight color, such as today's date in the calendar, follows the accent color in your system settings. A battery that's running low, or charging, takes on your system's warning or success color.

You can also write any other GTK CSS rule, for example to change fonts or spacing. These names stay the same between versions:

| Class                            | What it is                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `.hydatos-bar`                   | The bar                                                                         |
| `.hydatos-dropdown`              | Any menu or panel that opens from the bar                                       |
| `.hydatos-command-menu`          | The command menu                                                                |
| `.hydatos-command`               | One command in the command menu                                                 |
| `.hydatos-launcher`              | The app launcher's card                                                         |
| `.hydatos-launcher-entry`        | The launcher's search box                                                       |
| `.hydatos-launcher-row`          | One app in the launcher, with `.selected` on the one Enter starts               |
| `.hydatos-clock-panel`           | The panel that opens from the clock                                             |
| `.hydatos-calendar`              | The calendar, with `.day`, `.today`, `.weekend` and `.other-month` on its days  |
| `.hydatos-notification`          | One notification, in a banner or the clock panel, with `.critical` when urgent  |
| `.hydatos-notification-list`     | The scrolling list of notifications in the clock panel                          |
| `.hydatos-notification-banner`   | The window a notification banner pops up in                                     |
| `.hydatos-media-player`          | One media player's card in the clock panel                                      |
| `.hydatos-tray`                  | The tray icons in the bar                                                       |
| `.hydatos-tray-item`             | One app's tray icon, with `.open` while its menu is open                        |
| `.hydatos-tray-menu`             | The menu that opens from a tray icon                                            |
| `.hydatos-privacy-indicator`     | The orange pill shown while an app uses the microphone, camera or screen        |
| `.hydatos-privacy-menu`          | The menu that opens from the privacy pill, listing those apps                   |
| `.hydatos-update-indicator`      | The accent pill shown while a staged system update waits for a restart          |
| `.hydatos-quick-settings`        | The quick settings panel                                                        |
| `.hydatos-quick-toggle`          | A quick toggle pill, like Wi-Fi, with `.active` while it's on                   |
| `.hydatos-battery-capsule`       | The pill of batteries at the top of quick settings                              |
| `.hydatos-battery`               | One battery in that pill, with `.low` and `.charging`                           |
| `.hydatos-battery-row`           | One battery in the Batteries drawer, with `.low` and `.charging`                |
| `.hydatos-quick-settings-drawer` | The card that opens below a quick toggle or slider, like the Wi-Fi network list |
| `.hydatos-osd`                   | The on-screen display pill (volume, mute and brightness)                        |
| `.hydatos-lock-window`           | Each monitor's lock screen window, under the wallpaper and scrim                |
| `.hydatos-lock-screen`           | The lock screen content layer (sits above the wallpaper and scrim)              |
| `.hydatos-lock-scrim`            | The dark overlay that dims the lock screen wallpaper                            |
| `.hydatos-polkit-dialog`         | The Polkit authentication dialog card                                           |
| `.hydatos-power-dialog`          | The card that asks before restarting, powering off or logging out               |
| `.hydatos-wifi-dialog`           | The card that asks for a new Wi-Fi network's password                           |

```css
/* Square menus instead of rounded ones */
.hydatos-dropdown > contents {
  border-radius: 6px;
}
```

Rules that reach further inside these parts may stop matching when the shell changes. If something in the file is wrong, the shell skips it and logs a warning, which `journalctl --user -u hydatos-shell` shows.
