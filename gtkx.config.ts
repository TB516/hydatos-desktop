import { defineConfig } from "@gtkx/config";

export default defineConfig({
  applicationId: "io.github.TB516.HydatosShell",
  libraries: [
    "Gtk4LayerShell-1.0",
    "Gtk4SessionLock-1.0",
    "GioUnix-2.0",
    "NM-1.0",
    "Polkit-1.0",
    "PolkitAgent-1.0",
    "UPowerGlib-1.0",
    "Wp-0.5",
  ],
  agents: {
    reference: false,
    rules: false,
  },
});
