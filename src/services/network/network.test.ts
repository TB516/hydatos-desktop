import * as NM from "@gtkx/gi/nm";
import { expect, test } from "vitest";
import { wifiNetworks, wifiSecurity } from "./state.ts";

const accessPoint = (ssid: string, strength: number, extra: { connected?: boolean } = {}) => ({
  ssid,
  strength,
  security: "psk" as const,
  connected: extra.connected ?? false,
  saved: false,
});

test("counts access points with one name as one network, and lists the connected one first", () => {
  const networks = wifiNetworks([
    accessPoint("Cafe", 40),
    accessPoint("Home", 30, { connected: true }),
    accessPoint("Home", 75),
    accessPoint("Library", 40),
    accessPoint("Neighbour", 90),
  ]);

  expect(networks.map(({ ssid, strength, connected }) => [ssid, strength, connected])).toEqual([
    // The connected access point isn't always the strongest one with that name.
    ["Home", 75, true],
    ["Neighbour", 90, false],
    ["Cafe", 40, false],
    ["Library", 40, false],
  ]);
});

test("tells open, personal and enterprise networks apart from their access points' flags", () => {
  const { PRIVACY, NONE: OPEN } = NM._80211ApFlags;
  const {
    NONE,
    PAIR_CCMP,
    GROUP_CCMP,
    PAIR_TKIP,
    GROUP_TKIP,
    PAIR_WEP40,
    GROUP_WEP40,
    KEY_MGMT_PSK,
    KEY_MGMT_SAE,
    KEY_MGMT_802_1X,
    KEY_MGMT_OWE_TM,
  } = NM._80211ApSecurityFlags;
  const ccmp = PAIR_CCMP | GROUP_CCMP;

  expect(wifiSecurity(OPEN, NONE, NONE)).toBe("none");
  // The open half of an OWE transition pair.
  expect(wifiSecurity(OPEN, NONE, KEY_MGMT_OWE_TM)).toBe("none");
  // WPA, and WPA2 with WPA alongside.
  expect(wifiSecurity(PRIVACY, PAIR_TKIP | GROUP_TKIP | KEY_MGMT_PSK, NONE)).toBe("psk");
  expect(wifiSecurity(PRIVACY, PAIR_TKIP | KEY_MGMT_PSK, ccmp | KEY_MGMT_PSK)).toBe("psk");
  expect(wifiSecurity(PRIVACY, NONE, ccmp | KEY_MGMT_SAE)).toBe("psk");
  // WPA2/WPA3 transition.
  expect(wifiSecurity(PRIVACY, NONE, ccmp | KEY_MGMT_PSK | KEY_MGMT_SAE)).toBe("psk");
  expect(wifiSecurity(PRIVACY, NONE, ccmp | KEY_MGMT_802_1X)).toBe("enterprise");
  expect(wifiSecurity(PRIVACY, PAIR_WEP40 | GROUP_WEP40, NONE)).toBe("enterprise");
  expect(wifiSecurity(PRIVACY, NONE, NONE)).toBe("enterprise");
});
