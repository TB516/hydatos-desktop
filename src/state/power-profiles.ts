import { Cause, Effect, Stream } from "effect";
import { PowerProfiles } from "../services/power-profiles.ts";
import type { PowerProfile, PowerProfilesState } from "../services/power-profiles.ts";
import { shellRuntime } from "./runtime.ts";

export type { PowerProfile, PowerProfilesState };

/** The active power profile and the ones this machine supports, updated as they change. */
export const powerProfilesState = shellRuntime.atom(
  Stream.unwrap(PowerProfiles.useSync((powerProfiles) => powerProfiles.changes)),
);

/** Switches to a power profile. Failures go to the journal. */
export const setPowerProfile = shellRuntime.fn(
  Effect.fn("setPowerProfile")(function* (profile: PowerProfile) {
    const powerProfiles = yield* PowerProfiles;
    yield* powerProfiles
      .setProfile(profile)
      .pipe(
        Effect.catchTag("PowerProfilesCallFailed", (error) =>
          Effect.logError("Changing the power profile failed", Cause.fail(error)),
        ),
      );
  }),
);
