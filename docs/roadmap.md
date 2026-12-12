# Roadmap

What's next for the shell, in order. What the shell does and why is in [design.md](design.md).

1. **Animation leak.** The launcher, notification banners and greeter keep their animation-done signal handlers connected after the animation ends, so GTKX keeps those objects alive. Disconnect them the way the lock screen does.
2. **Flaky greeter test.** "Picks each user's last session" sometimes reads the last sessions before the write has landed.
3. **Logging.** `--log-level debug` leaves the shell blank. Fix that, then make it a working debug switch, and go through the existing warnings so only real problems log at Warn.
4. **Per-app volume.** Per-app volume in quick settings, and scrolling on the bar's volume icon to change the volume.
5. **Launcher actions and integrations.** A calculator and system actions (lock, log out, restart), ranked above other results, then search providers (`SearchProvider2` and standalone providers). On Wayland, `SearchProvider2` passes a timestamp instead of an activation token, so raising an open window may only mark it urgent.
6. **Container tests.** Automated tests that run in CI for the parts that need real system services (PAM, logind, homed).
7. **Settings app.** `hydatos-settings`: one app for every option, with no split between basic settings and a separate tweaks app. Hydatos keeps using GNOME's apps (Files, the file picker) rather than replacing them. Night Light comes with it, since its schedule and warmth need a settings page. It uses `wlr-gamma-control` (supported by niri, Hyprland and sway) and hides on compositors without it, like KDE and COSMIC, which have their own. Only one client can set gamma at a time, so it conflicts with tools like wlsunset.
8. **Optional modules and extensions.** A pass to make every part of the shell a module that can be turned off, like the update pill, which can't be yet. Then system stats and calendar events from Evolution Data Server, as modules a setting turns on or off. An extension system comes only if the modules outgrow on/off settings.
