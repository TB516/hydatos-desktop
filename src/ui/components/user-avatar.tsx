import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkLabel } from "@gtkx/jsx/gtk";

const avatarBase = css`
  border-radius: 999px;
  background-color: var(--accent-bg-color);
  color: var(--accent-fg-color);
  font-weight: 800;
`;

const avatarMd = css`
  min-width: 64px;
  min-height: 64px;
  font-size: 1.75em;
`;

const avatarLg = css`
  min-width: 88px;
  min-height: 88px;
  font-size: 2.35em;
`;

/** Circular user initial avatar shared across authentication surfaces (lock screen and Polkit). */
export function UserAvatar(props: { username: string; size: "md" | "lg" }) {
  const initial = (props.username[0] ?? "?").toUpperCase();

  return (
    <GtkLabel
      label={initial}
      halign={Gtk.Align.CENTER}
      cssClasses={cx(avatarBase, props.size === "lg" ? avatarLg : avatarMd)}
    />
  );
}
