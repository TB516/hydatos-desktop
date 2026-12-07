import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { AdwAvatar } from "@gtkx/jsx/adw";
import { useMemo } from "react";

/** Where AccountsService keeps each user's picture, the one GNOME Settings sets. */
const ACCOUNTS_SERVICE_ICONS = "/var/lib/AccountsService/icons";

/**
 * Where `systemd-homed` keeps each user's blob folder, outside their encrypted home, so their
 * `avatar` can show before they log in.
 */
const HOMED_BLOBS = "/var/cache/systemd/home";

const avatarSizes = { sm: 40, md: 64, lg: 88 };

/**
 * A user's round avatar for the lock screen, the login screen and Polkit: their account picture, or
 * else the initials of `name` (their `userDisplayName` by default) on a color picked from it.
 * `iconPath` is tried ahead of the usual account picture paths, since one in a home that isn't
 * mounted yet won't load, and `null` means initials only.
 */
export function UserAvatar(props: {
  username: string;
  size: keyof typeof avatarSizes;
  name?: string;
  iconPath?: string | null | undefined;
}) {
  const { username, iconPath } = props;
  const picture = useMemo(
    () => loadPicture(picturePaths(username, iconPath)),
    [username, iconPath],
  );

  return (
    <AdwAvatar
      size={avatarSizes[props.size]}
      text={props.name ?? userDisplayName(username)}
      showInitials
      customImage={picture}
      halign={Gtk.Align.CENTER}
    />
  );
}

/**
 * The name to show for `username`, under its avatar too so the label and initials agree: the full
 * name when it's the user running the shell and has one, else `username`.
 */
export function userDisplayName(username: string): string {
  if (username !== GLib.getUserName()) {
    return username;
  }

  // GLib reports "Unknown" when the account has no full name.
  const realName = GLib.getRealName();

  return realName === "" || realName === "Unknown" ? username : realName;
}

/** The paths to try for the avatar's picture: `iconPath` first when given, then the account picture's. */
function picturePaths(
  username: string,
  iconPath: string | null | undefined,
): ReadonlyArray<string> {
  if (iconPath === null) {
    return [];
  }

  const paths = accountPicturePaths(username);

  return iconPath === undefined ? paths : [iconPath, ...paths];
}

/**
 * Where `username`'s picture may be, best first: AccountsService's, homed's blob folder, then the
 * user's `~/.face`.
 */
function accountPicturePaths(username: string): ReadonlyArray<string> {
  // The name becomes part of a path, so one that could leave the folder gets no picture.
  if (username === "" || username === "." || username === ".." || /[/\0]/.test(username)) {
    return [];
  }

  const paths = [`${ACCOUNTS_SERVICE_ICONS}/${username}`, `${HOMED_BLOBS}/${username}/avatar`];

  // Only the shell's own user's home is known, and readable.
  if (username === GLib.getUserName()) {
    paths.push(`${GLib.getHomeDir()}/.face`);
  }

  return paths;
}

/** The first of `paths` that loads as an image, or null when none does. */
function loadPicture(paths: ReadonlyArray<string>): Gdk.Texture | null {
  for (const path of paths) {
    try {
      return Gdk.Texture.newFromFilename(path);
    } catch {
      // Missing or unreadable, which most accounts are: try the next one, or show initials.
    }
  }

  return null;
}
