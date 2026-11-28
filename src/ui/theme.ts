import { injectGlobal } from "@gtkx/css";

// The shell's colors as CSS variables, defaulting to GNOME Shell's dark palette. The user
// stylesheet can set any of them on `:root`. The accent comes from Adwaita's
// `--accent-bg-color`, which follows the system accent.
injectGlobal(`
  :root {
    --hydatos-bar-bg: #000000;
    --hydatos-bar-fg: #ffffff;
    --hydatos-card-bg: #36363a;
    --hydatos-card-fg: #ffffff;
    --hydatos-card-border: #424247;
    --hydatos-row-hover-bg: #53535a;
    --hydatos-dim-fg: #9b9b9d;
    --hydatos-lock-bg: #141418;
    --hydatos-error-fg: #ff7b63;
    --hydatos-privacy-bg: #e66100;
  }
`);

/** The shell's theme colors, for use in its styles. */
export const theme = {
  barBg: "var(--hydatos-bar-bg)",
  barFg: "var(--hydatos-bar-fg)",
  cardBg: "var(--hydatos-card-bg)",
  cardFg: "var(--hydatos-card-fg)",
  cardBorder: "var(--hydatos-card-border)",
  rowHoverBg: "var(--hydatos-row-hover-bg)",
  dimFg: "var(--hydatos-dim-fg)",
  lockBg: "var(--hydatos-lock-bg)",
  errorFg: "var(--hydatos-error-fg)",
  privacyBg: "var(--hydatos-privacy-bg)",
} as const;
