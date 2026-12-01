import { expect, test } from "vitest";
import { scopeUnitName } from "./launcher.ts";

test("names app scopes from the app ID without .desktop", () => {
  expect(scopeUnitName("org.gnome.Nautilus.desktop", "a1b2c3d4")).toBe(
    "app-hydatos-org.gnome.Nautilus-a1b2c3d4.scope",
  );
  expect(scopeUnitName("com.mitchellh.ghostty", "deadbeef")).toBe(
    "app-hydatos-com.mitchellh.ghostty-deadbeef.scope",
  );
});

test("names command scopes from the program file name with dashes replaced", () => {
  expect(scopeUnitName("/usr/bin/notify-send", "12345678")).toBe(
    "app-hydatos-notify_send-12345678.scope",
  );
  expect(scopeUnitName("xdg-open", "cafebabe")).toBe("app-hydatos-xdg_open-cafebabe.scope");
});
