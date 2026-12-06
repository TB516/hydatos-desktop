import * as Pango from "@gtkx/gi/pango";
import { GtkLabel } from "@gtkx/jsx/gtk";

/**
 * A one-line label that ellipsizes to fit the room it's given. An ellipsizing label still asks for
 * the width of its whole text, which would widen a menu or Quick Settings past its width, even from
 * a closed drawer, so this one asks for almost none and takes the room it gets with `hexpand`.
 */
export function FittedLabel(props: {
  label: string;
  hexpand?: boolean;
  cssClasses?: Array<string>;
}) {
  return (
    <GtkLabel
      label={props.label}
      xalign={0}
      hexpand={props.hexpand ?? false}
      ellipsize={Pango.EllipsizeMode.END}
      maxWidthChars={1}
      cssClasses={props.cssClasses ?? []}
    />
  );
}
