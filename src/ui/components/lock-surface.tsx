import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkCenterBox, GtkOverlay } from "@gtkx/jsx/gtk";
import { useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import type { Wallpaper } from "../../state/wallpaper.ts";
import { surfaceFill, textShadowColor, theme } from "../theme.ts";
import { WallpaperSurface } from "../wallpaper/wallpaper-surface.tsx";

// Blurs the wallpaper image behind the scrim, like GNOME Shell, scaled slightly inside an
// overflow-hidden parent so the blur doesn't fade in at the screen edges.
const blurredWallpaper = css`
  filter: blur(24px);
  transform: scale(1.1);
`;

// Dims the wallpaper, so the clock and the prompt stay readable on a bright one.
const scrim = css`
  background-color: alpha(${theme.lockBg}, 0.65);
`;

// Light tinted glass for a control on the scrim, so the blurred wallpaper's color shows through.
// `target` is the node that draws the control: `&` for a GtkButton, or `& > button` for a
// GtkMenuButton, which draws its own inner button.
const glass = (target: string) => css`
  ${target} {
    border: 1px solid alpha(${theme.cardFg}, 0.14);
    background-color: ${surfaceFill.idle};
    color: ${theme.cardFg};
    box-shadow: none;
  }

  ${target}:hover,
  ${target}:focus-visible {
    border-color: alpha(${theme.cardFg}, 0.24);
    background-color: ${surfaceFill.hover};
  }

  ${target}:checked,
  ${target}:active {
    border-color: alpha(${theme.cardFg}, 0.24);
    background-color: ${surfaceFill.active};
  }
`;

// Calm soft white, like GNOME Shell's, so a message reads over any wallpaper without clashing.
const softText = `
  color: alpha(${theme.cardFg}, 0.85);
  text-shadow: 0 1px 3px alpha(${textShadowColor}, 0.6);
`;

/**
 * Styles shared by the lock screen and the login screen, so both read the same: the window's
 * dark background, glass controls, the small clock at the top, the user's name, the round glass
 * password entry and the inline error text in its slot.
 */
export const lockStyles = {
  window: css`
    background-color: ${theme.lockBg};
    color: ${theme.cardFg};
  `,
  /** A glass button on the scrim, with its own shape and size. */
  glassButton: glass("&"),
  /** A glass menu button on the scrim, its inner button given its own shape and size. */
  glassMenuButton: glass("& > button"),
  /** Clear, so the wallpaper shows through. */
  content: css`
    color: ${theme.cardFg};
  `,
  topClock: css`
    font-weight: bold;
    font-feature-settings: "tnum";
    color: alpha(${theme.cardFg}, 0.9);
    text-shadow: 0 1px 3px alpha(${textShadowColor}, 0.55);
  `,
  usernameLabel: css`
    font-size: 1.25em;
    font-weight: 700;
    text-shadow: 0 1px 3px alpha(${textShadowColor}, 0.55);
  `,
  unlockEntry: css`
    min-height: 40px;
    padding: 0 12px 0 16px;
    border-radius: 999px;
    border: 1px solid alpha(${theme.cardFg}, 0.18);
    background-color: ${surfaceFill.idle};
    color: ${theme.cardFg};

    &:hover {
      border-color: alpha(${theme.cardFg}, 0.24);
      background-color: ${surfaceFill.hover};
    }

    /* One accent ring: the border plus a soft halo, without Adwaita's outline doubling it. */
    &:focus-within {
      border-color: var(--accent-bg-color);
      background-color: ${surfaceFill.hover};
      outline: none;
      box-shadow: 0 0 0 2px alpha(var(--accent-bg-color), 0.3);
    }
  `,
  /** A message on the scrim, like the login screen's notices. */
  message: css`
    ${softText}
  `,
  /** Like `message`, sized to sit under the entry. */
  errorLabel: css`
    ${softText}
    font-size: 0.92em;
    font-weight: normal;
  `,
  /**
   * Holds the error under the entry, keeping a line's height even while it's empty, so the avatar,
   * name and entry don't move when an error comes or goes. In `em`, so it grows with the error
   * text's line under text scaling (17px at the default 11pt).
   */
  errorSlot: css`
    min-height: 1.2em;
  `,
};

// A quick damped side-to-side shake for a failed attempt. GTK restarts an animation only when its
// name changes, so two identical copies take turns, and every failure shakes again.
const shakeKeyframes = (name: string) => `
  @keyframes ${name} {
    0% { transform: translateX(0); }
    15% { transform: translateX(-6px); }
    30% { transform: translateX(5px); }
    45% { transform: translateX(-4px); }
    60% { transform: translateX(3px); }
    75% { transform: translateX(-1px); }
    100% { transform: translateX(0); }
  }
`;

const shakeEven = css`
  ${shakeKeyframes("hydatos-lock-shake-a")}
  animation: hydatos-lock-shake-a 300ms ease-out;
`;

const shakeOdd = css`
  ${shakeKeyframes("hydatos-lock-shake-b")}
  animation: hydatos-lock-shake-b 300ms ease-out;
`;

/**
 * The CSS classes that shake a password entry each time `error` turns non-null, as a failed
 * attempt does after clearing it on submit. An error already showing when it mounts doesn't shake.
 */
export function useShakeOnError(error: string | null): Array<string> {
  const [shakes, setShakes] = useState(0);
  const mounted = useRef(false);

  useEffect(() => {
    if (mounted.current && error !== null) {
      setShakes((count) => count + 1);
    }

    mounted.current = true;
  }, [error]);

  return shakes === 0 ? [] : [shakes % 2 === 0 ? shakeEven : shakeOdd];
}

/**
 * The top row of the lock and login screens: `center`, like the clock, centered between the
 * optional `start` and `end` corner buttons. It's as tall as those 36px round buttons even
 * without them, so the clock sits at the same height on both screens.
 */
export function LockTopBar(props: {
  start?: ReactElement | undefined;
  center: ReactElement;
  end?: ReactElement | undefined;
}) {
  return (
    <GtkCenterBox
      marginTop={12}
      marginStart={16}
      marginEnd={16}
      heightRequest={36}
      startWidget={props.start}
      centerWidget={props.center}
      endWidget={props.end}
    />
  );
}

/**
 * A monitor's lock or login backdrop: `wallpaper` blurred behind a dark scrim
 * (`.hydatos-lock-scrim`), or the plain dark background when it's null, with `content` over it,
 * if any. Neither the wallpaper nor the scrim takes clicks.
 */
export function LockSurface(props: { wallpaper: Wallpaper | null; content: ReactNode }) {
  return (
    <GtkOverlay
      overlay={[
        <GtkBox
          key="scrim"
          visible={props.wallpaper !== null}
          canTarget={false}
          cssClasses={["hydatos-lock-scrim", scrim]}
        />,
        ...(props.content === null
          ? []
          : [
              <GtkBox key="content" hexpand vexpand>
                {props.content}
              </GtkBox>,
            ]),
      ]}
    >
      <GtkBox hexpand vexpand canTarget={false} overflow={Gtk.Overflow.HIDDEN}>
        <GtkBox
          hexpand
          vexpand
          canTarget={false}
          cssClasses={props.wallpaper?.kind === "image" ? [blurredWallpaper] : []}
        >
          <WallpaperSurface wallpaper={props.wallpaper} />
        </GtkBox>
      </GtkBox>
    </GtkOverlay>
  );
}
