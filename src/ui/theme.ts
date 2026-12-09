import { injectGlobal } from "@gtkx/css";

// The shell's colors, corner radii and shadows as CSS variables, the colors defaulting to GNOME Shell's
// dark palette. The user stylesheet can set any of them on `:root`. The accent comes from
// Adwaita's `--accent-bg-color`, which follows the system accent. Pills stay fully round, at
// 999px, rather than taking a radius from here.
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
    --hydatos-transition-bg: #000000;
    --hydatos-error-fg: #ff7b63;
    --hydatos-privacy-bg: #e66100;
    --hydatos-radius-panel: 30px;
    --hydatos-radius-drawer: 24px;
    --hydatos-radius-menu: 20px;
    --hydatos-radius-card: 18px;
    --hydatos-radius-row: 12px;
    --hydatos-radius-image: 8px;
    --hydatos-shadow-menu: 0 2px 4px rgba(0, 0, 0, 0.2);
    --hydatos-shadow-floating: 0 4px 16px rgba(0, 0, 0, 0.35);
    --hydatos-shadow-dialog: 0 8px 24px rgba(0, 0, 0, 0.38);
  }
`);

/** The shell's theme colors, corner radii and shadows, for use in its styles. */
export const theme = {
  barBg: "var(--hydatos-bar-bg)",
  barFg: "var(--hydatos-bar-fg)",
  cardBg: "var(--hydatos-card-bg)",
  cardFg: "var(--hydatos-card-fg)",
  cardBorder: "var(--hydatos-card-border)",
  rowHoverBg: "var(--hydatos-row-hover-bg)",
  dimFg: "var(--hydatos-dim-fg)",
  lockBg: "var(--hydatos-lock-bg)",
  /** What the login screen fades to as the session starts, matching the compositor's first frame. */
  transitionBg: "var(--hydatos-transition-bg)",
  errorFg: "var(--hydatos-error-fg)",
  privacyBg: "var(--hydatos-privacy-bg)",
  /** Big panels: the launcher, Quick Settings and the clock panel. */
  radiusPanel: "var(--hydatos-radius-panel)",
  /** Quick Settings' drawers. */
  radiusDrawer: "var(--hydatos-radius-drawer)",
  /** The bar's menus. */
  radiusMenu: "var(--hydatos-radius-menu)",
  /** Cards: notifications, the media card and dialogs. */
  radiusCard: "var(--hydatos-radius-card)",
  /** Rows, buttons and entries inside menus, panels and dialogs. */
  radiusRow: "var(--hydatos-radius-row)",
  /** Pictures, like album art and notification images. */
  radiusImage: "var(--hydatos-radius-image)",
  /** The bar's menus. */
  shadowMenu: "var(--hydatos-shadow-menu)",
  /** Things floating over windows on their own: notification banners and the OSD. */
  shadowFloating: "var(--hydatos-shadow-floating)",
  /** The launcher and dialogs. */
  shadowDialog: "var(--hydatos-shadow-dialog)",
} as const;

// Internal tokens built on the theme, which user stylesheets don't set directly.

/**
 * The fill of a tinted control on a card or the lock screen's scrim, like a pill button, when
 * idle, under the pointer or keyboard focus, and pressed or open.
 */
export const surfaceFill = {
  idle: `alpha(${theme.cardFg}, 0.1)`,
  hover: `alpha(${theme.cardFg}, 0.17)`,
  active: `alpha(${theme.cardFg}, 0.22)`,
} as const;

/** What dims the screen behind a dialog. */
export const scrimBg = "rgba(0, 0, 0, 0.45)";

/**
 * The shadow behind text drawn straight on the wallpaper, like the lock screen's clock. Always
 * dark, whatever the bar's colors, so light text stays readable on a bright wallpaper.
 */
export const textShadowColor = "#000000";
