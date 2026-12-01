# Hydatos Desktop

The desktop shell for Hydatos: a bar at the top of your screen, with a menu of your own commands on the left, a clock with your notifications, media controls, Do Not Disturb and a calendar in the middle, and quick settings on the right for sound and microphone, brightness, Wi-Fi, wired and VPN networking, Bluetooth, the keyboard backlight, dark style, keeping the screen awake, your battery and your connected devices' batteries, and power. It looks like GNOME Shell, but you can restyle it.

## Launch apps

The app launcher opens from a keyboard shortcut. Bind a key in your compositor to `hydatos-shell launcher toggle`, for example in niri:

```kdl
binds {
    Mod+Space { spawn "hydatos-shell" "launcher" "toggle"; }
}
```

Start typing to find an app by its name, what kind of app it is or its keywords. ↑ and ↓ (or Tab) pick a different app and Enter starts it. Escape, or a click outside the launcher, closes it. Before you type, it lists the apps you've used most, and most lately, first. It learns this from what you start, with nothing to set up.

## Customize the look

The shell reads your own stylesheet from `~/.config/hydatos-shell/style.css`. Create the file and the shell picks it up right away, and again every time you save it. Delete the file to go back to the default look.

The simplest change is a color. Set any of these on `:root`:

| Variable                 | What it colors                                                             |
| ------------------------ | -------------------------------------------------------------------------- |
| `--hydatos-bar-bg`       | The bar's background                                                       |
| `--hydatos-bar-fg`       | The bar's text and icons                                                   |
| `--hydatos-card-bg`      | Menus, panels, the launcher, notification banners, OSD and dialogs         |
| `--hydatos-card-fg`      | Text in menus, panels, OSD and dialogs                                     |
| `--hydatos-card-border`  | The edge around menus, panels and inputs                                   |
| `--hydatos-row-hover-bg` | A hovered menu row or button                                               |
| `--hydatos-dim-fg`       | Quieter text, like weekdays and hints                                      |
| `--hydatos-lock-bg`      | The lock screen background                                                 |
| `--hydatos-error-fg`     | Error text in authentication prompts                                       |
| `--hydatos-privacy-bg`   | The privacy pill, shown while an app uses the microphone, camera or screen |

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

You can also write any other GTK CSS rule, for example to change corner radius, fonts or spacing. These names stay the same between versions:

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
| `.hydatos-quick-settings`        | The quick settings panel                                                        |
| `.hydatos-quick-toggle`          | A quick toggle pill, like Wi-Fi, with `.active` while it's on                   |
| `.hydatos-battery-capsule`       | The pill of batteries at the top of quick settings                              |
| `.hydatos-battery`               | One battery in that pill, with `.low` and `.charging`                           |
| `.hydatos-battery-row`           | One battery in the Batteries drawer, with `.low` and `.charging`                |
| `.hydatos-quick-settings-drawer` | The card that opens below a quick toggle or slider, like the Wi-Fi network list |
| `.hydatos-osd`                   | The on-screen display pill (volume, mute and brightness)                        |
| `.hydatos-lock-screen`           | The lock screen surface                                                         |
| `.hydatos-polkit-dialog`         | The Polkit authentication dialog card                                           |
| `.hydatos-power-dialog`          | The card that asks before restarting, powering off or logging out               |

```css
/* Square menus instead of rounded ones */
.hydatos-dropdown > contents {
  border-radius: 6px;
}
```

Rules that reach further inside these parts may stop matching when the shell changes. If something in the file is wrong, the shell skips it and logs a warning, which `journalctl --user -u hydatos-shell` shows.
