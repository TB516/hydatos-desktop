// The shell's shared animation timings, so things that move alike feel alike. Internal: user
// stylesheets don't get these, unlike the colors in `theme.ts`.

/** A quick crossfade, for overlays, dialogs and the OSD showing and hiding. */
export const FADE_MS = 100;

/** The bar's menus and notification banners gliding out. */
export const GLIDE_MS = 160;

/** The glide's curve: a fast start, so it feels immediate, and a soft settle. */
export const GLIDE_CURVE = "cubic-bezier(0.16, 1, 0.3, 1)";

/** The lock screen and the login screen fading, so locking, unlocking and logging in read the same. */
export const LOCK_FADE_MS = 200;

/** Quick Settings' drawers and the launcher rolling open and shut. */
export const SLIDE_MS = 220;

/** The CSS `transition` for a row or button lighting up under the pointer or keyboard. */
export const ROW_HOVER_TRANSITION = "background-color 150ms ease-out, color 150ms ease-out";
