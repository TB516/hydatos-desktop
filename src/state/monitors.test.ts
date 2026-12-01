import { expect, test } from "vitest";
import { selectBarMonitors } from "./monitors.ts";

// Plain stand-ins with a connector, since GDK lists real monitors only with a display.
const laptop = { getConnector: () => "eDP-1" };
const left = { getConnector: () => "DP-1" };
const right = { getConnector: () => "HDMI-A-1" };
const attached = [laptop, left, right];

test("picks the first monitor, or every one", () => {
  expect(selectBarMonitors(attached, "first")).toEqual([laptop]);
  expect(selectBarMonitors(attached, "all")).toEqual(attached);
  expect(selectBarMonitors([], "first")).toEqual([]);
});

test("picks named monitors in the order named, or the first when none is attached", () => {
  expect(selectBarMonitors(attached, ["HDMI-A-1", "Virtual-1", "DP-1"])).toEqual([right, left]);
  expect(selectBarMonitors(attached, ["Virtual-1"])).toEqual([laptop]);
});
