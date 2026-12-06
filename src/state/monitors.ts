import type * as Gdk from "@gtkx/gi/gdk";
import { Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Monitors } from "../services/monitors.ts";
import type { BarMonitors } from "../services/settings/resolve.ts";
import { shellRuntime } from "./runtime.ts";
import { shellSettings } from "./settings.ts";

/** The monitors currently attached, updated as they are plugged in and unplugged. */
export const monitors = shellRuntime.atom(
  Stream.unwrap(Monitors.useSync((service) => service.changes)),
);

/**
 * The monitors `choice` picks for bars, from those attached: the first one, every one, or those
 * with the named connectors in the order named, falling back to the first monitor when none of
 * them is attached. Wayland has no primary monitor, so the first one GDK lists counts as it.
 */
export function selectBarMonitors<Monitor extends { getConnector(): string | null }>(
  attached: ReadonlyArray<Monitor>,
  choice: BarMonitors,
): ReadonlyArray<Monitor> {
  if (choice === "all") {
    return attached;
  }

  if (choice === "first") {
    return attached.slice(0, 1);
  }

  const named = [...new Set(choice)].flatMap((connector) =>
    attached.filter((monitor) => monitor.getConnector() === connector),
  );

  return named.length > 0 ? named : attached.slice(0, 1);
}

/** The monitors that get a bar, from the settings' `bar.monitors`. Empty until settings load. */
export const barMonitors = Atom.make((get): ReadonlyArray<Gdk.Monitor> => {
  const settings = get(shellSettings);

  if (!AsyncResult.isSuccess(settings)) {
    return [];
  }

  return selectBarMonitors(
    AsyncResult.getOrElse(get(monitors), () => []),
    settings.value.bar.monitors,
  );
});
