import { useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkImage, GtkLabel, GtkMenuButton } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { audioState } from "../../../state/audio.ts";
import type { PrivacyKind, PrivacyUse } from "../../../state/audio.ts";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { theme } from "../../theme.ts";

const privacyKinds = {
  microphone: { iconName: "audio-input-microphone-symbolic", label: "Microphone" },
  camera: { iconName: "camera-web-symbolic", label: "Camera" },
  "screen-share": { iconName: "screen-shared-symbolic", label: "Screen sharing" },
} satisfies Record<PrivacyKind, { iconName: string; label: string }>;

// GNOME's orange privacy pill with icons in the bar's color, a little lighter while hovered or
// open, and a little shorter than the bar's other buttons, so it reads as a badge. Its margin
// keeps it clear of the buttons beside it, which sit without a gap. The extra class outranks the
// bar's pill rules, including while hovered and open.
const pill = css`
  &.hydatos-privacy-indicator > button {
    min-height: 22px;
    margin: 4px;
    padding: 0 8px;
    background-color: ${theme.privacyBg};
    color: ${theme.barFg};
  }

  &.hydatos-privacy-indicator > button:hover,
  &.hydatos-privacy-indicator > button:checked,
  &.hydatos-privacy-indicator > button:checked:hover {
    background-color: shade(${theme.privacyBg}, 1.12);
  }
`;

const row = css`
  padding: 9px 12px;
`;

const appLabel = css`
  font-weight: bold;
`;

const usesLabel = css`
  color: ${theme.dimFg};
  font-weight: normal;
`;

type AppCapture = {
  readonly appName: string;
  readonly kinds: ReadonlyArray<PrivacyKind>;
};

/**
 * The bar's privacy pill: the microphone, camera and screen sharing icons while any app captures
 * them, hidden otherwise. Clicking it lists which apps are capturing what.
 */
export function PrivacyIndicator() {
  const audio = useAtomValue(audioState);
  const uses = AsyncResult.isSuccess(audio) ? audio.value.privacy : [];

  if (uses.length === 0) {
    return null;
  }

  // The service sorts uses by kind, so the icons keep the same order.
  const activeKinds = [...new Set(uses.map((use) => use.kind))];

  return (
    <GtkMenuButton
      hasFrame={false}
      tooltipText="Privacy"
      accessibleLabel="Privacy"
      cssClasses={["hydatos-privacy-indicator", pill]}
      popover={
        <BarDropdown size="menu" name="hydatos-privacy-menu">
          <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={260}>
            {appCaptures(uses).map((capture) => (
              <AppCaptureRow key={capture.appName} capture={capture} />
            ))}
          </GtkBox>
        </BarDropdown>
      }
    >
      <PrivacyIcons kinds={activeKinds} />
    </GtkMenuButton>
  );
}

function AppCaptureRow(props: { capture: AppCapture }) {
  const uses = props.capture.kinds.map((kind) => privacyKinds[kind].label).join(", ");

  return (
    <GtkBox spacing={12} cssClasses={[row]}>
      <GtkBox orientation={Gtk.Orientation.VERTICAL} hexpand>
        <GtkLabel label={props.capture.appName} xalign={0} cssClasses={[appLabel]} />
        <GtkLabel label={uses} xalign={0} cssClasses={[usesLabel]} />
      </GtkBox>
      <PrivacyIcons kinds={props.capture.kinds} />
    </GtkBox>
  );
}

function PrivacyIcons(props: { kinds: ReadonlyArray<PrivacyKind> }) {
  return (
    <GtkBox spacing={6} valign={Gtk.Align.CENTER}>
      {props.kinds.map((kind) => (
        <GtkImage key={kind} iconName={privacyKinds[kind].iconName} />
      ))}
    </GtkBox>
  );
}

/** Each capturing app once, with everything it captures, in the service's order. */
function appCaptures(uses: ReadonlyArray<PrivacyUse>): ReadonlyArray<AppCapture> {
  const kindsByApp = new Map<string, Array<PrivacyKind>>();

  for (const use of uses) {
    const kinds = kindsByApp.get(use.appName) ?? [];
    kinds.push(use.kind);
    kindsByApp.set(use.appName, kinds);
  }

  return [...kindsByApp].map(([appName, kinds]) => ({ appName, kinds }));
}
