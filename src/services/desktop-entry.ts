import * as GioUnix from "@gtkx/gi/giounix";
import { Cause, Effect, Schema } from "effect";

/** An app's desktop entry threw while it was read. */
class DesktopEntryUnreadable extends Schema.TaggedError<
  DesktopEntryUnreadable,
  { readonly brand: unique symbol }
>()("DesktopEntryUnreadable", {
  cause: Schema.Defect(),
}) {}

/** The display name and icon from an installed app's `.desktop` entry. */
export type DesktopEntryInfo = {
  readonly name: string;
  readonly icon: string | null;
};

/**
 * Reads an app's name and icon from its `.desktop` file by ID (with or without the `.desktop`
 * suffix), or null when it isn't installed or can't be read.
 */
export function readDesktopEntry(desktopEntry: string): Effect.Effect<DesktopEntryInfo | null> {
  return Effect.try({
    try: () => {
      const fileId = desktopEntry.endsWith(".desktop") ? desktopEntry : `${desktopEntry}.desktop`;
      const appInfo = GioUnix.DesktopAppInfo.new(fileId);

      if (appInfo === null) {
        return null;
      }

      const icon = appInfo.getIcon()?.toString();
      return {
        name: appInfo.getName(),
        icon: icon === undefined || icon === "" ? null : icon,
      };
    },
    catch: (cause) => new DesktopEntryUnreadable({ cause }),
  }).pipe(
    Effect.catch((error) =>
      Effect.logDebug("An app's desktop entry is unreadable", Cause.fail(error)).pipe(
        Effect.as(null),
      ),
    ),
  );
}
