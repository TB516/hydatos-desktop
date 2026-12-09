import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import {
  GtkBox,
  GtkImage,
  GtkLabel,
  GtkRevealer,
  GtkScrolledWindow,
  GtkSeparator,
  GtkSwitch,
} from "@gtkx/jsx/gtk";
import { useState } from "react";
import type { ReactNode } from "react";
import {
  copiedTailscaleAddress,
  setTailscaleAllowLanAccess,
  setTailscaleExitNode,
  setTailscaleRunning,
  showTailscaleCopied,
  switchTailscaleProfile,
  tailscaleTile,
} from "../../../state/tailscale.ts";
import type { TailscalePeer, TailscaleState } from "../../../state/tailscale.ts";
import { FittedLabel } from "../../components/fitted-label.tsx";
import { SLIDE_MS } from "../../motion.ts";
import { theme } from "../../theme.ts";
import { DrawerMessage, DrawerRow } from "./drawer.tsx";
import type { QuickToggleTile } from "./quick-toggle.tsx";
import tailscaleIconName from "./tailscale-symbolic.svg?icon";

// Long lists show this many rows and scroll, so a big tailnet or Mullvad's countries can't grow the
// panel past a small screen, which closes it.
const LIST_ROWS = 6;
// A drawer row's height with the gap below it.
const ROW_HEIGHT = 36;

const sectionTitle = css`
  padding: 6px 10px 2px;
  color: ${theme.dimFg};
  font-size: 0.9em;
  font-weight: bold;
`;

const hint = css`
  color: ${theme.dimFg};
`;

const separator = css`
  margin: 4px 0;
  background-color: alpha(${theme.cardFg}, 0.1);
`;

/** What the operator hint tells the user to run, to let them control `tailscaled` without root. */
export const OPERATOR_HINT = "Run sudo tailscale set --operator=$USER to control Tailscale";

/**
 * The Tailscale quick toggle: the pill brings Tailscale up or down, and its drawer copies
 * addresses and picks the exit node and account. Hidden while the module is off, without
 * `tailscaled`, and before the machine is logged in.
 */
export function useTailscaleToggle(): QuickToggleTile | null {
  const tailscale = useAtomValue(tailscaleTile);
  const setRunning = useAtomSet(setTailscaleRunning);

  if (tailscale === null) {
    return null;
  }

  return {
    id: "tailscale",
    label: "Tailscale",
    subtitle: tailscaleSubtitle(tailscale),
    iconName: tailscaleIconName,
    active: tailscale.running,
    onToggle: () => setRunning(!tailscale.running),
    drawerTitle: "Tailscale",
    drawer: <TailscaleDrawer tailscale={tailscale} />,
  };
}

/**
 * Status under the pill's title: `Connecting…` while starting, `Needs approval` when waiting on
 * machine authorization, `Exit: <node>` when using an exit node, else the tailnet's name (or
 * `Connected`), and nothing while down.
 */
function tailscaleSubtitle(tailscale: TailscaleState): string | null {
  if (!tailscale.running) {
    return null;
  }

  if (tailscale.backendState === "Starting") {
    return "Connecting…";
  }

  if (tailscale.backendState === "NeedsMachineAuth") {
    return "Needs approval";
  }

  const exitNode = tailscale.peers.find((peer) => peer.id === tailscale.exitNodeId);

  if (exitNode !== undefined) {
    return `Exit: ${exitNodeLabel(exitNode)}`;
  }

  return tailscale.tailnetName ?? "Connected";
}

/** A tailnet device by its name, and a Mullvad node by its city, since its name is a code. */
function exitNodeLabel(peer: TailscalePeer): string {
  return peer.location === null ? peer.name : `${peer.location.city}, ${peer.location.country}`;
}

function TailscaleDrawer(props: { tailscale: TailscaleState }) {
  const { tailscale } = props;

  return (
    <>
      {tailscale.operatorRequired && <DrawerMessage label={OPERATOR_HINT} />}
      {tailscale.running ? (
        <ConnectedSections tailscale={tailscale} />
      ) : (
        <DrawerMessage label="Tailscale is off" />
      )}
      <Profiles tailscale={tailscale} />
    </>
  );
}

function Profiles(props: { tailscale: TailscaleState }) {
  const { tailscale } = props;
  const switchProfile = useAtomSet(switchTailscaleProfile);

  if (tailscale.profiles.length < 2) {
    return null;
  }

  return (
    <Section title="Profiles">
      {tailscale.profiles.map((profile) => {
        const current = profile.id === tailscale.currentProfileId;

        return (
          <DrawerRow
            key={profile.id}
            label={profile.name}
            subtitle={profile.account !== profile.name ? profile.account : undefined}
            checked={current}
            onClicked={() => {
              if (!current) {
                switchProfile(profile.id);
              }
            }}
          />
        );
      })}
    </Section>
  );
}

function ConnectedSections(props: { tailscale: TailscaleState }) {
  const { tailscale } = props;
  // Mullvad's nodes are shared into the tailnet, rather than being its devices.
  const devices = tailscale.peers.filter((peer) => peer.online && peer.location === null);
  const deviceCount = (tailscale.self === null ? 0 : 1) + devices.length;

  return (
    <>
      {deviceCount > 0 && (
        <Section title="Devices" separator={tailscale.operatorRequired}>
          <ScrollingList rows={deviceCount}>
            {tailscale.self !== null && (
              <CopyRow
                label={tailscale.self.name === "" ? "This device" : tailscale.self.name}
                iconName={deviceIconName(tailscale.self.os)}
                address={tailscale.self.ipv4}
              />
            )}
            {devices.map((peer) => (
              <CopyRow
                key={peer.id}
                label={peer.name}
                iconName={deviceIconName(peer.os)}
                address={peer.ipv4}
              />
            ))}
          </ScrollingList>
        </Section>
      )}
      <ExitNodes tailscale={tailscale} />
    </>
  );
}

/** A device's icon by its operating system: a phone for iOS and Android, else a computer. */
function deviceIconName(os: string): string {
  const name = os.toLowerCase();

  return name === "ios" || name === "android" ? "phone-symbolic" : "computer-symbolic";
}

/** A row that copies `address` to the clipboard, saying so for a moment in place of it. */
function CopyRow(props: { label: string; address: string | null; iconName?: string }) {
  const copied = useAtomValue(copiedTailscaleAddress);
  const showCopied = useAtomSet(showTailscaleCopied);
  const { address } = props;

  return (
    <DrawerRow
      label={props.label}
      iconName={props.iconName}
      sensitive={address !== null}
      trailing={
        address !== null && (
          <GtkLabel
            label={copied === address ? "Copied" : address}
            cssClasses={["numeric", hint]}
          />
        )
      }
      onClicked={() => {
        const display = Gdk.Display.getDefault();

        if (address === null || display === null) {
          return;
        }

        display.getClipboard().set(address);
        showCopied(address);
      }}
    />
  );
}

function ExitNodes(props: { tailscale: TailscaleState }) {
  const { tailscale } = props;
  const setExitNode = useAtomSet(setTailscaleExitNode);
  const setAllowLanAccess = useAtomSet(setTailscaleAllowLanAccess);
  const [mullvadOpen, setMullvadOpen] = useState(false);

  const options = tailscale.peers.filter((peer) => peer.exitNodeOption);

  if (options.length === 0) {
    return null;
  }

  // The tailnet's own exit nodes, online ones first, then Mullvad's by country.
  const ownNodes = options
    .filter((peer) => peer.location === null)
    .toSorted((a, b) => Number(b.online) - Number(a.online));
  const countries = mullvadCountries(options);
  const active = options.find((peer) => peer.id === tailscale.exitNodeId);

  return (
    <Section title="Exit Node">
      <DrawerRow
        label="None"
        checked={tailscale.exitNodeId === null}
        onClicked={() => setExitNode(null)}
      />
      {ownNodes.map((peer) => (
        <DrawerRow
          key={peer.id}
          label={peer.name}
          checked={peer.id === tailscale.exitNodeId}
          sensitive={peer.online}
          trailing={!peer.online && <GtkLabel label="Offline" cssClasses={[hint]} />}
          onClicked={() => setExitNode(peer.id)}
        />
      ))}
      {countries.length > 0 && (
        <>
          <DrawerRow
            label="Mullvad"
            checked={active !== undefined && active.location !== null}
            trailing={<GtkImage iconName={mullvadOpen ? "go-down-symbolic" : "go-next-symbolic"} />}
            onClicked={() => setMullvadOpen((open) => !open)}
          />
          <GtkRevealer
            revealChild={mullvadOpen}
            transitionType={Gtk.RevealerTransitionType.SLIDE_DOWN}
            transitionDuration={SLIDE_MS}
          >
            <GtkBox marginStart={12}>
              <ScrollingList rows={countries.length}>
                {countries.map((country) => (
                  <DrawerRow
                    key={country.code}
                    label={country.name}
                    checked={active?.location?.countryCode === country.code}
                    sensitive={country.best !== null}
                    onClicked={() => {
                      if (country.best !== null) {
                        setExitNode(country.best.id);
                      }
                    }}
                  />
                ))}
              </ScrollingList>
            </GtkBox>
          </GtkRevealer>
        </>
      )}
      {active !== undefined && (
        <DrawerRow
          label="Allow LAN access"
          trailing={
            <GtkSwitch
              active={tailscale.allowLanAccess}
              canTarget={false}
              focusable={false}
              valign={Gtk.Align.CENTER}
            />
          }
          onClicked={() => setAllowLanAccess(!tailscale.allowLanAccess)}
        />
      )}
    </Section>
  );
}

type MullvadCountry = {
  readonly code: string;
  readonly name: string;
  /** The online node Mullvad ranks best in the country, or null while none are online. */
  readonly best: TailscalePeer | null;
};

/** Mullvad's exit nodes, one entry per country, by name, so dozens of cities stay one list. */
function mullvadCountries(options: ReadonlyArray<TailscalePeer>): ReadonlyArray<MullvadCountry> {
  const countries = new Map<string, MullvadCountry>();

  for (const peer of options) {
    if (peer.location === null) {
      continue;
    }

    const country = countries.get(peer.location.countryCode) ?? {
      code: peer.location.countryCode,
      name: peer.location.country,
      best: null,
    };
    const better =
      peer.online &&
      (country.best === null || peer.location.priority > (country.best.location?.priority ?? 0));

    countries.set(peer.location.countryCode, better ? { ...country, best: peer } : country);
  }

  return [...countries.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

function Section(props: { title: string; separator?: boolean; children: ReactNode }) {
  return (
    <>
      {props.separator !== false && <GtkSeparator cssClasses={[separator]} />}
      <FittedLabel label={props.title} cssClasses={[sectionTitle]} />
      {props.children}
    </>
  );
}

/**
 * A drawer's rows, scrolling once there are more than `LIST_ROWS`. Its height stays fixed rather
 * than following the rows (`propagateNaturalHeight`), which inside the panel's popover closes it.
 */
function ScrollingList(props: { rows: number; children: ReactNode }) {
  const list = (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} spacing={2}>
      {props.children}
    </GtkBox>
  );

  if (props.rows <= LIST_ROWS) {
    return list;
  }

  return (
    <GtkScrolledWindow
      hscrollbarPolicy={Gtk.PolicyType.NEVER}
      minContentHeight={LIST_ROWS * ROW_HEIGHT}
      maxContentHeight={LIST_ROWS * ROW_HEIGHT}
    >
      {list}
    </GtkScrolledWindow>
  );
}
