// A stand-in UPower keyboard backlight on the test worker's private D-Bus. Neither tier has a
// keyboard backlight for the real UPower to find, so this serves the methods the shell calls,
// with UPower's change signal.

import * as GLib from "@gtkx/gi/glib";
import { Effect } from "effect";
import { exportDBusObject } from "../../src/services/dbus/server.ts";
import type { DBusInterfaceSpec } from "../../src/services/dbus/server.ts";
import { ownBusName, privateBus } from "./dbus.ts";

const BACKLIGHT_PATH = "/org/freedesktop/UPower/KbdBacklight";

const backlightInterface = {
  name: "org.freedesktop.UPower.KbdBacklight",
  methods: [
    { name: "GetBrightness", args: [{ name: "value", type: "i", direction: "out" }] },
    { name: "GetMaxBrightness", args: [{ name: "value", type: "i", direction: "out" }] },
    { name: "SetBrightness", args: [{ name: "value", type: "i", direction: "in" }] },
  ],
} as const satisfies DBusInterfaceSpec;

/**
 * Starts the stand-in backlight for the scope at `brightness` out of `maxBrightness`, owning
 * UPower's bus name on its own connection. Returns a way to press the keyboard's own
 * brightness key, which changes it without the shell.
 */
export const fakeKeyboardBacklight = Effect.fn("fakeKeyboardBacklight")(function* (options: {
  readonly brightness: number;
  readonly maxBrightness: number;
}) {
  const bus = yield* privateBus;
  let brightness = options.brightness;

  const setBrightness = (value: number, source: "external" | "internal") => {
    brightness = value;
    bus.emitSignal(
      null,
      BACKLIGHT_PATH,
      backlightInterface.name,
      "BrightnessChangedWithSource",
      new GLib.Variant("(is)", [value, source]),
    );
  };

  yield* exportDBusObject(bus, BACKLIGHT_PATH, backlightInterface, {
    GetBrightness: (_parameters, invocation) => {
      invocation.returnValue(new GLib.Variant("(i)", [brightness]));
    },
    GetMaxBrightness: (_parameters, invocation) => {
      invocation.returnValue(new GLib.Variant("(i)", [options.maxBrightness]));
    },
    SetBrightness: (parameters, invocation) => {
      setBrightness(parameters.getChildValue(0).getInt32(), "external");
      invocation.returnValue(null);
    },
  });

  yield* ownBusName(bus, "org.freedesktop.UPower");

  return {
    /** Sets the brightness the way the keyboard's own key does. */
    pressKey: (value: number) => Effect.sync(() => setBrightness(value, "internal")),
  };
});
