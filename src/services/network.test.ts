import { expect, test } from "vitest";
import { wifiNetworks } from "./network.ts";

const accessPoint = (ssid: string, strength: number, extra: { connected?: boolean } = {}) => ({
  ssid,
  strength,
  secured: true,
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
