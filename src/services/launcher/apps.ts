import * as Gio from "@gtkx/gi/gio";
import * as GioUnix from "@gtkx/gi/giounix";
import { Cause, Context, Effect, Layer } from "effect";

/** An installed app the launcher can find and start. */
export type DesktopApp = {
  /** The desktop ID, such as `org.gnome.Nautilus.desktop`. */
  readonly appId: string;
  readonly name: string;
  /** What kind of app it is, such as "File Manager". */
  readonly genericName: string | null;
  /** The desktop entry's `Comment`. */
  readonly description: string | null;
  readonly keywords: ReadonlyArray<string>;
  /** A themed icon name or an absolute file path, as `Gio.Icon.toString()` gives it. */
  readonly icon: string | null;
};

/** The installed desktop apps that should show up in menus. */
export class InstalledApps extends Context.Service<
  InstalledApps,
  {
    /**
     * Reads the installed apps again, so apps installed or removed since the last read show up
     * without restarting the shell. Apps with `NoDisplay`, `Hidden` or `OnlyShowIn` keeping them
     * out are left out.
     */
    readonly list: Effect.Effect<ReadonlyArray<DesktopApp>>;
  }
>()("hydatos-shell/InstalledApps") {
  static readonly layer = Layer.succeed(
    InstalledApps,
    InstalledApps.of({
      list: Effect.sync(() => Gio.AppInfo.getAll().flatMap(readApp)).pipe(
        // A GTKX binding that throws is a defect, which would leave the launcher with nothing.
        Effect.catchDefect((defect) =>
          Effect.logWarning("Could not list installed apps", Cause.die(defect)).pipe(Effect.as([])),
        ),
      ),
    }),
  );
}

function readApp(info: Gio.AppInfo): Array<DesktopApp> {
  const appId = info.getId();

  if (appId === null || !info.shouldShow()) {
    return [];
  }

  const desktop = info instanceof GioUnix.DesktopAppInfo ? info : null;

  return [
    {
      appId,
      name: info.getName(),
      genericName: desktop?.getGenericName() ?? null,
      description: info.getDescription(),
      keywords: desktop?.getKeywords() ?? [],
      icon: info.getIcon()?.toString() ?? null,
    },
  ];
}
