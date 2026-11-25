# Hydatos Desktop

The desktop shell for Hydatos: a bar at the top of your screen, with a menu of your own commands on the left and a clock with a calendar in the middle. It looks like GNOME Shell, but you can restyle it.

## Customize the look

The shell reads your own stylesheet from `~/.config/hydatos-shell/style.css`. Create the file and the shell picks it up right away, and again every time you save it. Delete the file to go back to the default look.

The simplest change is a color. Set any of these on `:root`:

| Variable                 | What it colors                           |
| ------------------------ | ---------------------------------------- |
| `--hydatos-bar-bg`       | The bar's background                     |
| `--hydatos-bar-fg`       | The bar's text and icons                 |
| `--hydatos-card-bg`      | Menus, panels, OSD and dialogs           |
| `--hydatos-card-fg`      | Text in menus, panels, OSD and dialogs   |
| `--hydatos-card-border`  | The edge around menus, panels and inputs |
| `--hydatos-row-hover-bg` | A hovered menu row or button             |
| `--hydatos-dim-fg`       | Quieter text, like weekdays and hints    |
| `--hydatos-lock-bg`      | The lock screen background               |
| `--hydatos-error-fg`     | Error text in authentication prompts     |

For example, a dark blue bar with softer menus:

```css
:root {
  --hydatos-bar-bg: #0b1a33;
  --hydatos-card-bg: #1e2a40;
  --hydatos-card-border: #2c3a55;
  --hydatos-row-hover-bg: #2c3a55;
}
```

The highlight color, such as today's date in the calendar, follows the accent color in your system settings.

You can also write any other GTK CSS rule, for example to change corner radius, fonts or spacing. These names stay the same between versions:

| Class                    | What it is                                                                     |
| ------------------------ | ------------------------------------------------------------------------------ |
| `.hydatos-bar`           | The bar                                                                        |
| `.hydatos-dropdown`      | Any menu or panel that opens from the bar                                      |
| `.hydatos-command-menu`  | The command menu                                                               |
| `.hydatos-command`       | One command in the command menu                                                |
| `.hydatos-clock-panel`   | The panel that opens from the clock                                            |
| `.hydatos-calendar`      | The calendar, with `.day`, `.today`, `.weekend` and `.other-month` on its days |
| `.hydatos-osd`           | The on-screen display pill (volume, mute and brightness)                       |
| `.hydatos-lock-screen`   | The lock screen surface                                                        |
| `.hydatos-polkit-dialog` | The Polkit authentication dialog card                                          |

```css
/* Square menus instead of rounded ones */
.hydatos-dropdown > contents {
  border-radius: 6px;
}
```

Rules that reach further inside these parts may stop matching when the shell changes. If something in the file is wrong, the shell skips it and logs a warning, which `journalctl --user -u hydatos-shell` shows.
