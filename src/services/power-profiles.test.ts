import { expect, test } from "vitest";
import { powerProfilesState } from "./power-profiles.ts";

test("leaves out profiles the shell doesn't know, and is unavailable on an unknown active one", () => {
  const profiles = [{ Profile: "power-saver" }, { Profile: "turbo" }, { Profile: "balanced" }];

  expect(powerProfilesState({ ActiveProfile: "balanced", Profiles: profiles })).toEqual({
    available: true,
    activeProfile: "balanced",
    profiles: ["power-saver", "balanced"],
    performanceDegraded: null,
  });
  expect(powerProfilesState({ ActiveProfile: "turbo", Profiles: profiles }).available).toBe(false);
});
