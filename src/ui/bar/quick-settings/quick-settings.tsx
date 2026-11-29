import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkMenuButton, GtkSeparator } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Fragment, useEffect, useState } from "react";
import { type AudioState, audioState, speakerOsd } from "../../../state/audio.ts";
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
import { BatteryCapsule, BatteryRows, batteryDevices } from "./batteries.tsx";
import { useBluetoothToggle } from "./bluetooth.tsx";
import { useDarkStyleToggle } from "./dark-style.tsx";
import { Drawer, DrawerRow, dimmed } from "./drawer.tsx";
import { useKeepAwakeToggle } from "./keep-awake.tsx";
import { useKeyboardBacklightToggle } from "./keyboard-backlight.tsx";
import { networkIconName, useVpnToggle, useWifiToggle, useWiredToggle } from "./network.tsx";
import { usePowerModeToggle } from "./power-mode.tsx";
import { QuickToggle, type QuickToggleTile } from "./quick-toggle.tsx";
import { BrightnessSlider, MicrophoneSlider, VolumeSlider } from "./sliders.tsx";

const PANEL_WIDTH = 360;

// The panel's own text is regular weight, rather than the bar's bold.
const panel = css`
  font-weight: normal;
`;

const pillShape = css`
  min-height: 40px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);

  &:hover {
    background-color: alpha(currentColor, 0.2);
  }
`;

const circleButton = css`
  min-width: 40px;
  padding: 0;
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
 * opens GNOME's system panel, with the batteries, sliders, quick toggles and the power menu.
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
            onCloseDrawer={() => setOpenDrawer(null)}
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
  onCloseDrawer: () => void;
  onClose: () => void;
}) {
  const audio = AsyncResult.getOrElse(useAtomValue(audioState), () => null);
  const battery = AsyncResult.getOrElse(useAtomValue(batteryState), () => null);
  const lock = useAtomSet(lockSession);
  const runPower = useAtomSet(runPowerAction);
  const requestPower = useAtomSet(requestPowerAction);
  const tiles = [
    useWifiToggle(),
    useWiredToggle(),
    useBluetoothToggle(),
    useVpnToggle(),
    usePowerModeToggle(),
    useKeyboardBacklightToggle(),
    useDarkStyleToggle(),
    useKeepAwakeToggle(),
  ].filter((tile) => tile !== null);

  const batteries = batteryDevices(battery);

  // If the control whose drawer was open vanishes or loses its drawer, stop fading the rest, and
  // forget the drawer, so it doesn't open again by itself when the control comes back.
  const drawerGone =
    props.openDrawer !== null && !hasDrawer(props.openDrawer, audio, batteries, tiles);
  const openDrawer = drawerGone ? null : props.openDrawer;
  const { onCloseDrawer } = props;

  useEffect(() => {
    if (drawerGone) {
      onCloseDrawer();
    }
  }, [drawerGone, onCloseDrawer]);

  const anyDrawerOpen = openDrawer !== null;
  // Fades every control but the one whose drawer is open.
  const dimmedUnlessOpen = (id: string) => anyDrawerOpen && openDrawer !== id;

  const confirmPower = (action: ConfirmablePowerAction) => {
    props.onClose();
    requestPower(action);
  };

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={PANEL_WIDTH} cssClasses={[panel]}>
      <GtkBox spacing={12}>
        {batteries.length > 0 ? (
          <BatteryCapsule
            devices={batteries}
            cssClasses={cx(
              pillShape,
              openDrawer === "batteries" && openButton,
              dimmedUnlessOpen("batteries") && dimmed,
            )}
            onClicked={() => props.onToggleDrawer("batteries")}
          />
        ) : (
          // Keeps Lock and Power at the right.
          <GtkBox hexpand />
        )}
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
            openDrawer === "power" && openButton,
            dimmedUnlessOpen("power") && dimmed,
          )}
          onClicked={() => props.onToggleDrawer("power")}
        />
      </GtkBox>
      <Drawer
        open={openDrawer === "batteries"}
        title="Batteries"
        iconName={battery?.present === true ? battery.iconName : "battery-good-symbolic"}
        active={false}
      >
        <BatteryRows devices={batteries} />
      </Drawer>
      <Drawer
        open={openDrawer === "power"}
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
        outputsOpen={openDrawer === "audio-output"}
        dimmed={dimmedUnlessOpen("audio-output")}
        onToggleOutputs={() => props.onToggleDrawer("audio-output")}
      />
      <MicrophoneSlider
        inputsOpen={openDrawer === "audio-input"}
        dimmed={dimmedUnlessOpen("audio-input")}
        onToggleInputs={() => props.onToggleDrawer("audio-input")}
      />
      <BrightnessSlider dimmed={anyDrawerOpen} />

      {pairs(tiles).map((row) => (
        <Fragment key={row.map((tile) => tile.id).join(" ")}>
          <GtkBox homogeneous spacing={12} marginTop={12}>
            {row.map((tile) => (
              <QuickToggle
                key={tile.id}
                tile={tile}
                expanded={openDrawer === tile.id}
                dimmed={dimmedUnlessOpen(tile.id)}
                onToggleDrawer={() => props.onToggleDrawer(tile.id)}
              />
            ))}
            {/* Keeps a lone tile at half width. */}
            {row.length === 1 && <GtkBox />}
          </GtkBox>
          {row.map(
            (tile) =>
              tile.drawerTitle !== undefined && (
                <Drawer
                  key={tile.id}
                  open={openDrawer === tile.id}
                  title={tile.drawerTitle}
                  iconName={tile.iconName}
                  active={tile.active}
                >
                  {tile.drawer}
                </Drawer>
              ),
          )}
        </Fragment>
      ))}
    </GtkBox>
  );
}

/** Whether `id` still names a drawer that's mounted right now. */
function hasDrawer(
  id: string,
  audio: AudioState | null,
  batteries: ReadonlyArray<unknown>,
  tiles: ReadonlyArray<QuickToggleTile>,
): boolean {
  if (id === "power") {
    return true;
  }

  // A desktop's last connected device can go away while the drawer is open.
  if (id === "batteries") {
    return batteries.length > 0;
  }

  if (id === "audio-output") {
    return audio !== null && audio.speaker !== null && audio.outputs.length > 1;
  }

  if (id === "audio-input") {
    return audio !== null && audio.microphone !== null && audio.inputs.length > 1;
  }

  return tiles.some((tile) => tile.id === id && tile.drawerTitle !== undefined);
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
