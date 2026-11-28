import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkMenuButton, GtkSeparator } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Fragment, useEffect, useState } from "react";
import { audioState, speakerOsd } from "../../../state/audio.ts";
import { type BatteryState, batteryState } from "../../../state/battery.ts";
import { bluetoothState } from "../../../state/bluetooth.ts";
import { brightnessLevel } from "../../../state/brightness.ts";
import { lockSession } from "../../../state/lock-screen.ts";
import { networkState } from "../../../state/network.ts";
import { openQuickSettingsPanels } from "../../../state/osd.ts";
import {
  type ConfirmablePowerAction,
  requestPowerAction,
  runPowerAction,
} from "../../../state/power.ts";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { theme } from "../../theme.ts";
import { useBluetoothToggle } from "./bluetooth.tsx";
import { Drawer, DrawerRow, dimmed } from "./drawer.tsx";
import { networkIconName, useWifiToggle } from "./network.tsx";
import { usePowerModeToggle } from "./power-mode.tsx";
import { QuickToggle, type QuickToggleTile } from "./quick-toggle.tsx";
import { BrightnessSlider, VolumeSlider } from "./sliders.tsx";

// The panel's own text is regular weight, rather than the bar's bold.
const panel = css`
  font-weight: normal;
`;

const pillShape = css`
  min-height: 40px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);
`;

const batteryPill = css`
  padding: 0 14px;
`;

const circleButton = css`
  min-width: 40px;
  padding: 0;

  &:hover {
    background-color: alpha(currentColor, 0.2);
  }
`;

// GNOME tints the Power button while its menu is open, without the accent color.
const openButton = css`
  background-color: alpha(${theme.cardFg}, 0.2);
`;

const separator = css`
  margin: 4px 12px;
  background-color: alpha(${theme.cardFg}, 0.1);
`;

/**
 * The bar's Quick Settings: a button with network, Bluetooth, volume and battery status that
 * opens GNOME's system panel, with sliders, quick toggles and the power menu.
 */
export function QuickSettings() {
  const [isOpen, setIsOpen] = useState(false);
  // Which drawer is open, if any. Only one opens at a time.
  const [openDrawer, setOpenDrawer] = useState<string | null>(null);
  const setOpenPanels = useAtomSet(openQuickSettingsPanels);
  const refreshBrightness = useAtomRefresh(brightnessLevel);

  // Keeps the OSD away while this bar's panel is open.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setOpenPanels((count) => count + 1);
    return () => setOpenPanels((count) => count - 1);
  }, [isOpen, setOpenPanels]);

  // Closing from inside the panel, like Lock does, also goes through here, so it closes the drawer.
  const setOpen = (open: boolean) => {
    setIsOpen(open);

    if (!open) {
      setOpenDrawer(null);
      return;
    }

    // sysfs sends no changes, so this picks up brightness changed outside the shell.
    refreshBrightness();
  };

  return (
    <GtkMenuButton
      hasFrame={false}
      tooltipText="Quick Settings"
      accessibleLabel="Quick Settings"
      active={isOpen}
      onNotifyActive={setOpen}
      popover={
        <BarDropdown size="panel" name="hydatos-quick-settings">
          <QuickSettingsPanel
            openDrawer={openDrawer}
            onToggleDrawer={(id) => setOpenDrawer((current) => (current === id ? null : id))}
            onClose={() => setOpen(false)}
          />
        </BarDropdown>
      }
    >
      <StatusIcons />
    </GtkMenuButton>
  );
}

/** The bar button's icons. Each one hides when its hardware or service is missing. */
function StatusIcons() {
  const network = AsyncResult.getOrElse(useAtomValue(networkState), () => null);
  const bluetooth = AsyncResult.getOrElse(useAtomValue(bluetoothState), () => null);
  const audio = AsyncResult.getOrElse(useAtomValue(audioState), () => null);
  const battery = AsyncResult.getOrElse(useAtomValue(batteryState), () => null);

  const networkIcon = network === null ? null : networkIconName(network);
  const bluetoothOn = bluetooth !== null && bluetooth.available && bluetooth.powered;
  const speaker = audio?.speaker ?? null;
  const batteryPresent = battery !== null && battery.present;

  return (
    <GtkBox spacing={8}>
      {networkIcon !== null && <GtkImage iconName={networkIcon} />}
      {bluetoothOn && <GtkImage iconName="bluetooth-active-symbolic" />}
      {speaker !== null && <GtkImage iconName={speakerOsd(speaker).iconName} />}
      {batteryPresent && <BatteryStatus battery={battery} />}
      {/* Something to click on a machine with none of the above. */}
      {networkIcon === null && !bluetoothOn && speaker === null && !batteryPresent && (
        <GtkImage iconName="system-shutdown-symbolic" />
      )}
    </GtkBox>
  );
}

function BatteryStatus(props: { battery: BatteryState }) {
  return (
    <GtkBox spacing={4}>
      <GtkImage iconName={props.battery.iconName} />
      <GtkLabel label={`${props.battery.percentage}%`} />
    </GtkBox>
  );
}

function QuickSettingsPanel(props: {
  openDrawer: string | null;
  onToggleDrawer: (id: string) => void;
  onClose: () => void;
}) {
  const battery = AsyncResult.getOrElse(useAtomValue(batteryState), () => null);
  const lock = useAtomSet(lockSession);
  const runPower = useAtomSet(runPowerAction);
  const requestPower = useAtomSet(requestPowerAction);
  const tiles = [useWifiToggle(), useBluetoothToggle(), usePowerModeToggle()].filter(
    (tile) => tile !== null,
  );

  const anyDrawerOpen = props.openDrawer !== null;
  // Fades every control but the one whose drawer is open.
  const dimmedUnlessOpen = (id: string) => anyDrawerOpen && props.openDrawer !== id;

  const confirmPower = (action: ConfirmablePowerAction) => {
    props.onClose();
    requestPower(action);
  };

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={360} cssClasses={[panel]}>
      <GtkBox spacing={12}>
        {battery !== null && battery.present && (
          <GtkBox cssClasses={cx(pillShape, batteryPill, anyDrawerOpen && dimmed)}>
            <BatteryStatus battery={battery} />
          </GtkBox>
        )}
        <GtkBox hexpand />
        <GtkButton
          iconName="system-lock-screen-symbolic"
          tooltipText="Lock"
          accessibleLabel="Lock"
          cssClasses={cx(pillShape, circleButton, anyDrawerOpen && dimmed)}
          onClicked={() => {
            props.onClose();
            lock();
          }}
        />
        <GtkButton
          iconName="system-shutdown-symbolic"
          tooltipText="Power"
          accessibleLabel="Power"
          cssClasses={cx(
            pillShape,
            circleButton,
            props.openDrawer === "power" && openButton,
            dimmedUnlessOpen("power") && dimmed,
          )}
          onClicked={() => props.onToggleDrawer("power")}
        />
      </GtkBox>
      <Drawer
        open={props.openDrawer === "power"}
        title="Power Off"
        iconName="system-shutdown-symbolic"
        active={false}
      >
        <DrawerRow
          label="Suspend"
          onClicked={() => {
            props.onClose();
            runPower("suspend");
          }}
        />
        <DrawerRow label="Restart…" onClicked={() => confirmPower("restart")} />
        <DrawerRow label="Power Off…" onClicked={() => confirmPower("power-off")} />
        <GtkSeparator cssClasses={[separator]} />
        <DrawerRow label="Log Out…" onClicked={() => confirmPower("log-out")} />
      </Drawer>

      <VolumeSlider
        outputsOpen={props.openDrawer === "audio-output"}
        dimmed={dimmedUnlessOpen("audio-output")}
        onToggleOutputs={() => props.onToggleDrawer("audio-output")}
      />
      <BrightnessSlider dimmed={anyDrawerOpen} />

      {pairs(tiles).map((row) => (
        <Fragment key={row.map((tile) => tile.id).join(" ")}>
          <GtkBox homogeneous spacing={12} marginTop={12}>
            {row.map((tile) => (
              <QuickToggle
                key={tile.id}
                tile={tile}
                expanded={props.openDrawer === tile.id}
                dimmed={dimmedUnlessOpen(tile.id)}
                onToggleDrawer={() => props.onToggleDrawer(tile.id)}
              />
            ))}
            {/* Keeps a lone tile at half width. */}
            {row.length === 1 && <GtkBox />}
          </GtkBox>
          {row.map((tile) => (
            <Drawer
              key={tile.id}
              open={props.openDrawer === tile.id}
              title={tile.drawerTitle}
              iconName={tile.iconName}
              active={tile.active}
            >
              {tile.drawer}
            </Drawer>
          ))}
        </Fragment>
      ))}
    </GtkBox>
  );
}

/** The tiles in rows of two, so each row's drawers open right below it. */
function pairs(
  tiles: ReadonlyArray<QuickToggleTile>,
): ReadonlyArray<ReadonlyArray<QuickToggleTile>> {
  const rows: Array<ReadonlyArray<QuickToggleTile>> = [];

  for (let index = 0; index < tiles.length; index += 2) {
    rows.push(tiles.slice(index, index + 2));
  }

  return rows;
}
