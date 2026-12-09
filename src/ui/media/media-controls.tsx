import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gio from "@gtkx/gi/gio";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  mediaPlayers,
  nextMediaTrack,
  playPauseMedia,
  previousMediaTrack,
  raiseMediaPlayer,
} from "../../state/media.ts";
import type { MediaPlayer } from "../../state/media.ts";
import { isThemedIcon } from "../bar/tray/tray-icon.tsx";
import { FittedLabel } from "../components/fitted-label.tsx";
import { surfaceFill, theme } from "../theme.ts";

const ART_SIZE = 48;
/** Shown for a track without art, from a player without an icon. */
const FALLBACK_ICON = "audio-x-generic-symbolic";

// Matches the listed notification cards below it.
const card = css`
  padding: 12px;
  border-radius: ${theme.radiusCard};
  background-color: alpha(${theme.cardFg}, 0.08);
`;

// Padded rather than spaced, so it doesn't move when it turns into a button.
const info = css`
  min-height: 0;
  padding: 0;
  border-radius: ${theme.radiusImage};
`;

const raisableInfo = css`
  &:hover,
  &:focus-visible {
    background-color: alpha(${theme.cardFg}, 0.06);
  }
`;

const artFrame = css`
  min-width: ${ART_SIZE}px;
  min-height: ${ART_SIZE}px;
  border-radius: ${theme.radiusImage};
  background-color: alpha(${theme.cardFg}, 0.1);
`;

const titleLabel = css`
  font-weight: bold;
`;

// Buttons make their text bold, and only the title should be.
const subtitleLabel = css`
  color: ${theme.dimFg};
  font-weight: normal;
`;

const transportButton = css`
  min-width: 36px;
  min-height: 36px;
  padding: 0;
  border-radius: 999px;
`;

const transportInteractive = css`
  &:hover,
  &:focus-visible {
    background-color: ${surfaceFill.hover};
  }
`;

const transportDisabled = css`
  opacity: 0.45;
`;

/**
 * GNOME-style media cards above the clock panel's notifications, one per player, playing ones
 * first: the track's art, title and artist, and previous, play or pause, and next buttons.
 * Clicking the art or title brings the player's window up and runs `onRaise`, for closing the
 * panel. Without players, it's nothing at all.
 */
export function MediaControls(props: { onRaise: () => void; onFocusLeaving?: () => void }) {
  const players = AsyncResult.getOrElse(useAtomValue(mediaPlayers), () => []);

  if (players.length === 0) {
    return null;
  }

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={6}>
      {players.map((player) => (
        <MediaPlayerCard
          key={player.busName}
          player={player}
          onRaise={props.onRaise}
          onFocusLeaving={props.onFocusLeaving}
        />
      ))}
    </GtkBox>
  );
}

function MediaPlayerCard(props: {
  player: MediaPlayer;
  onRaise: () => void;
  onFocusLeaving?: (() => void) | undefined;
}) {
  const { player, onFocusLeaving } = props;
  const cardRef = useRef<Gtk.Box | null>(null);
  const playPause = useAtomSet(playPauseMedia);
  const next = useAtomSet(nextMediaTrack);
  const previous = useAtomSet(previousMediaTrack);
  const raise = useAtomSet(raiseMediaPlayer);
  const isPlaying = player.status === "playing";
  // Without a title, the player's name stands in for it rather than repeating below it.
  const subtitle = [player.artist, player.title === null ? null : player.identity]
    .filter((part) => part !== null)
    .join(" · ");

  // When a player quits or hides while one of its buttons has focus, move focus back into the
  // popover before GTK unmounts the card and drops focus back to the bar's menu button.
  useLayoutEffect(() => {
    const card = cardRef.current;

    return () => {
      if (card !== null && card.getFocusChild() !== null) {
        onFocusLeaving?.();
      }
    };
  }, [onFocusLeaving]);

  return (
    <GtkBox ref={cardRef} spacing={12} cssClasses={cx("hydatos-media-player", card)}>
      {/* Stays mounted as a button and only becomes interactive when the player can be raised,
          like the clock panel's TodayButton. */}
      <GtkButton
        hexpand
        focusable={player.canRaise}
        canTarget={player.canRaise}
        tooltipText={player.canRaise ? `Open ${player.identity}` : undefined}
        cssClasses={cx("flat", info, player.canRaise && raisableInfo)}
        onClicked={() => {
          raise(player.busName);
          props.onRaise();
        }}
      >
        <GtkBox spacing={12}>
          <MediaArt player={player} />
          <GtkBox orientation={Gtk.Orientation.VERTICAL} hexpand valign={Gtk.Align.CENTER}>
            <FittedLabel
              label={player.title ?? player.identity}
              hexpand
              cssClasses={[titleLabel]}
            />
            {subtitle !== "" && (
              <FittedLabel label={subtitle} hexpand cssClasses={[subtitleLabel]} />
            )}
          </GtkBox>
        </GtkBox>
      </GtkButton>
      <GtkBox spacing={6} valign={Gtk.Align.CENTER}>
        <TransportButton
          iconName="media-skip-backward-symbolic"
          label="Previous"
          enabled={player.canGoPrevious}
          onClicked={() => previous(player.busName)}
        />
        <TransportButton
          iconName={isPlaying ? "media-playback-pause-symbolic" : "media-playback-start-symbolic"}
          label={isPlaying ? "Pause" : "Play"}
          enabled={isPlaying ? player.canPause : player.canPlay}
          onClicked={() => playPause(player.busName)}
        />
        <TransportButton
          iconName="media-skip-forward-symbolic"
          label="Next"
          enabled={player.canGoNext}
          onClicked={() => next(player.busName)}
        />
      </GtkBox>
    </GtkBox>
  );
}

/**
 * A round button that stays sensitive and toggles focusable/canTarget instead, so a player
 * dropping support mid-click doesn't boot keyboard focus out of the popover and break Escape.
 */
function TransportButton(props: {
  iconName: string;
  label: string;
  enabled: boolean;
  onClicked: () => void;
}) {
  return (
    <GtkButton
      iconName={props.iconName}
      accessibleLabel={props.label}
      tooltipText={props.enabled ? props.label : undefined}
      focusable={props.enabled}
      canTarget={props.enabled}
      cssClasses={cx(
        "flat",
        transportButton,
        props.enabled ? transportInteractive : transportDisabled,
      )}
      onClicked={props.onClicked}
    />
  );
}

/** The track's art, rounded, or the player's icon, or a generic one, on a rounded tile. */
function MediaArt(props: { player: MediaPlayer }) {
  const { art, appIcon } = props.player;
  const fileIcon = useMemo(
    () =>
      appIcon !== null && appIcon.startsWith("/")
        ? Gio.FileIcon.new(Gio.File.newForPath(appIcon))
        : null,
    [appIcon],
  );

  if (art !== null) {
    return (
      <GtkBox overflow={Gtk.Overflow.HIDDEN} valign={Gtk.Align.CENTER} cssClasses={[artFrame]}>
        <GtkImage paintable={art} pixelSize={ART_SIZE} />
      </GtkBox>
    );
  }

  if (fileIcon !== null) {
    return (
      <GtkImage gicon={fileIcon} pixelSize={32} valign={Gtk.Align.CENTER} cssClasses={[artFrame]} />
    );
  }

  const hasAppIcon = appIcon !== null && isThemedIcon(appIcon);

  // The image centers its icon on the tile it fills.
  return (
    <GtkImage
      iconName={hasAppIcon ? appIcon : FALLBACK_ICON}
      pixelSize={hasAppIcon ? 32 : 24}
      valign={Gtk.Align.CENTER}
      cssClasses={[artFrame]}
    />
  );
}
