import * as Gio from "@gtkx/gi/gio";
import * as GioUnix from "@gtkx/gi/giounix";
import type * as GLib from "@gtkx/gi/glib";
import { Cause, Effect, Option, Schema } from "effect";

/** How much a notification asks for attention. Critical ones get past Do Not Disturb. */
export type NotificationUrgency = "low" | "normal" | "critical";

/** Raw pixels from an app's `image-data` hint, 8 bits per channel, RGB or RGBA, row by row. */
export type NotificationPixels = {
  readonly width: number;
  readonly height: number;
  readonly rowstride: number;
  readonly hasAlpha: boolean;
  readonly bytes: Uint8Array;
};

/** The picture beside a notification: a themed icon, an image file, or raw pixels. */
export type NotificationImage =
  | { readonly kind: "icon"; readonly iconName: string }
  | { readonly kind: "file"; readonly path: string }
  | ({ readonly kind: "pixels" } & NotificationPixels);

/** A button an app offers on its notification. */
export type NotificationAction = {
  readonly key: string;
  readonly label: string;
};

/** A notification an app sent, read from its `Notify` call. */
export type Notification = {
  readonly id: number;
  /** The app's name, or the name from its desktop entry when it sent none. */
  readonly appName: string;
  readonly image: NotificationImage | null;
  /** Plain text. */
  readonly summary: string;
  /** Pango markup with only bold, italic and underline left in, safe to show as markup. */
  readonly body: string;
  /** Up to three buttons, without the `default` action. */
  readonly actions: ReadonlyArray<NotificationAction>;
  /** Whether clicking the notification itself invokes its `default` action. */
  readonly hasDefaultAction: boolean;
  readonly urgency: NotificationUrgency;
  /** Shown as a banner but never kept in the list. */
  readonly transient: boolean;
  /** Stays after one of its actions is invoked. */
  readonly resident: boolean;
  /** Milliseconds, 0 to stay until dismissed, or -1 for the shell's default. */
  readonly expireTimeout: number;
};

/** One `Notify` call's arguments, unpacked in the call and read after it. */
export type NotifyCall = {
  readonly id: number;
  readonly appName: string;
  readonly appIcon: string;
  readonly summary: string;
  readonly body: string;
  readonly actions: ReadonlyArray<string>;
  readonly hints: { readonly [name: string]: unknown };
  readonly expireTimeout: number;
};

/** Only the hints the shell uses, looked up without unpacking arbitrary extra hints from apps. */
const knownHintKeys = [
  "desktop-entry",
  "image-data",
  "image_data",
  "icon_data",
  "image-path",
  "image_path",
  "urgency",
  "transient",
  "resident",
] as const;

/** Unpacks only the hints the shell reads from a `Notify` call's `a{sv}` dictionary. */
export function readKnownHints(dict: GLib.Variant): Record<string, unknown> {
  const hints: Record<string, unknown> = {};

  for (const key of knownHintKeys) {
    const value = dict.lookupValue(key, null);

    if (value !== null) {
      hints[key] = value.recursiveUnpack();
    }
  }

  return hints;
}

/** Reads one hint, or undefined when it's missing or isn't the shape the spec gives it. */
function hintOf<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  const decode = Schema.decodeUnknownOption(schema);
  return (value: unknown): S["Type"] | undefined => Option.getOrUndefined(decode(value));
}

const stringHint = hintOf(Schema.String);
const booleanHint = hintOf(Schema.Boolean);
const intHint = hintOf(Schema.Int);
// width, height, rowstride, has_alpha, bits_per_sample, channels, data
const imageDataHint = hintOf(
  Schema.Tuple([
    Schema.Int,
    Schema.Int,
    Schema.Int,
    Schema.Boolean,
    Schema.Int,
    Schema.Int,
    Schema.Uint8Array,
  ]),
);

/** The notification an app's `Notify` call describes, filling gaps from its desktop entry. */
export function readNotification(call: NotifyCall): Effect.Effect<Notification> {
  return Effect.gen(function* () {
    const { hints } = call;
    const desktopEntry = stringHint(hints["desktop-entry"]);
    const app = desktopEntry === undefined ? null : yield* readDesktopEntry(desktopEntry);
    const pixels = notificationPixels(
      imageDataHint(hints["image-data"]) ?? imageDataHint(hints["image_data"]),
    );
    const iconPixels = notificationPixels(imageDataHint(hints["icon_data"]));
    const imagePath = stringHint(hints["image-path"]) ?? stringHint(hints["image_path"]);
    const [actions, hasDefaultAction] = notificationActions(call.actions);

    // The spec's order: image-data, image-path, app_icon, then icon_data. A desktop entry's icon
    // fills in for apps that send none.
    const image =
      (pixels === null ? null : { kind: "pixels" as const, ...pixels }) ??
      imageFromString(imagePath ?? "") ??
      imageFromString(call.appIcon) ??
      (iconPixels === null ? null : { kind: "pixels" as const, ...iconPixels }) ??
      imageFromString(app?.icon ?? "");

    return {
      id: call.id,
      appName: call.appName === "" ? (app?.name ?? "") : call.appName,
      image,
      summary: call.summary,
      body: toSafeMarkup(call.body),
      actions,
      hasDefaultAction,
      urgency: urgencyOf(intHint(hints["urgency"])),
      transient: booleanHint(hints["transient"]) ?? false,
      resident: booleanHint(hints["resident"]) ?? false,
      expireTimeout: call.expireTimeout,
    };
  });
}

/** An app's name and icon from its desktop entry, or null when it isn't installed. */
function readDesktopEntry(
  desktopEntry: string,
): Effect.Effect<{ readonly name: string; readonly icon: string } | null> {
  return Effect.sync(() => {
    const appInfo = GioUnix.DesktopAppInfo.new(`${desktopEntry}.desktop`);

    if (appInfo === null) {
      return null;
    }

    return { name: appInfo.getName(), icon: appInfo.getIcon()?.toString() ?? "" };
  }).pipe(
    // A GTKX binding that throws is a defect, which would otherwise end the stream.
    Effect.catchDefect((defect) =>
      Effect.logDebug("A notification's desktop entry is unreadable", Cause.die(defect)).pipe(
        Effect.as(null),
      ),
    ),
  );
}

/**
 * The visible buttons from the spec's flat list of key and label pairs, at most three, and
 * whether it has a `default` action. A pair missing its label is dropped.
 */
function notificationActions(
  flat: ReadonlyArray<string>,
): [actions: ReadonlyArray<NotificationAction>, hasDefaultAction: boolean] {
  const actions: Array<NotificationAction> = [];
  let hasDefaultAction = false;

  for (let index = 0; index + 1 < flat.length; index += 2) {
    const key = flat[index] ?? "";
    const label = flat[index + 1] ?? "";

    if (key === "default") {
      hasDefaultAction = true;
      continue;
    }

    if (key !== "" && label !== "" && actions.length < 3) {
      actions.push({ key, label });
    }
  }

  return [actions, hasDefaultAction];
}

function urgencyOf(urgency: number | undefined): NotificationUrgency {
  switch (urgency) {
    case 0:
      return "low";
    case 2:
      return "critical";
    default:
      return "normal";
  }
}

/** The `image-data` pixels when they're 8-bit RGB or RGBA that fill their size, else null. */
function notificationPixels(
  data: readonly [number, number, number, boolean, number, number, Uint8Array] | undefined,
): NotificationPixels | null {
  if (data === undefined) {
    return null;
  }

  const [width, height, rowstride, hasAlpha, bitsPerSample, channels, bytes] = data;
  const rowBytes = width * channels;

  if (
    width <= 0 ||
    height <= 0 ||
    bitsPerSample !== 8 ||
    channels !== (hasAlpha ? 4 : 3) ||
    rowstride < rowBytes ||
    bytes.length < rowstride * (height - 1) + rowBytes
  ) {
    return null;
  }

  return { width, height, rowstride, hasAlpha, bytes };
}

/**
 * An icon name, an absolute path or a `file://` URI as an image, or null for an empty string
 * or a URI that isn't a local file.
 */
function imageFromString(value: string): NotificationImage | null {
  if (value === "") {
    return null;
  }

  if (value.startsWith("/")) {
    return { kind: "file", path: value };
  }

  if (value.includes("://")) {
    const path = Gio.File.newForUri(value).getPath();
    return path === null ? null : { kind: "file", path };
  }

  return { kind: "icon", iconName: value };
}

// Matches only the spec's formatting tags (`<b>`, `<i>`, `<u>`) plus `<a href=...>` / `</a>` /
// `<img ...>` (stripped with their text kept), so ordinary angle brackets like `<ada@example.com>`
// or `Vec<String>` are never deleted.
const tagPattern = /<(\/?)([biu])>|<(?:a\s+href=[^<>]*|\/a|img\s+[^<>]*)>/gi;
const entityPattern = /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;
const namedEntities: { readonly [name: string]: string } = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * Turns an app's body into Pango markup that always parses. The spec's markup is a small
 * subset that apps often get wrong, so the body is rebuilt rather than checked: text is escaped
 * after decoding the entities the spec allows, only `<b>`, `<i>` and `<u>` survive as a properly
 * nested set, and `<a href=...>` / `<img ...>` tags are stripped with their text kept while
 * unrelated `<...>` text (like email addresses or generics) is preserved verbatim.
 */
function toSafeMarkup(body: string): string {
  const open: Array<string> = [];
  let markup = "";
  let last = 0;

  for (const match of body.matchAll(tagPattern)) {
    markup += escapeText(body.slice(last, match.index));
    last = match.index + match[0].length;

    const tag = match[2]?.toLowerCase();

    if (tag === undefined) {
      continue;
    }

    const closing = match[1] === "/";

    if (!closing) {
      open.push(tag);
      markup += `<${tag}>`;
      continue;
    }

    // A closing tag closes everything opened after its match, and is dropped without one.
    const index = open.lastIndexOf(tag);

    if (index === -1) {
      continue;
    }

    for (const inner of open.splice(index).reverse()) {
      markup += `</${inner}>`;
    }
  }

  markup += escapeText(body.slice(last));

  for (const tag of open.reverse()) {
    markup += `</${tag}>`;
  }

  return markup;
}

function escapeText(text: string): string {
  return decodeEntities(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function decodeEntities(text: string): string {
  return text.replaceAll(entityPattern, (entity, name: string) => {
    if (!name.startsWith("#")) {
      return namedEntities[name] ?? entity;
    }

    const codePoint = name.startsWith("#x")
      ? Number.parseInt(name.slice(2), 16)
      : Number.parseInt(name.slice(1), 10);

    // Pango rejects NUL, surrogates and code points outside Unicode, so those are dropped.
    const valid =
      codePoint > 0 && codePoint <= 0x10_ffff && (codePoint < 0xd800 || codePoint > 0xdfff);

    return valid ? String.fromCodePoint(codePoint) : "";
  });
}
