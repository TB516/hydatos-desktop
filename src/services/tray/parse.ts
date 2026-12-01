import { Option, Schema } from "effect";

/** Where an item lives when it registers with only its bus name. */
const DEFAULT_ITEM_PATH = "/StatusNotifierItem";

/** One icon size an app sent: ARGB32 pixels in network byte order, row by row. */
export type TrayPixmap = {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
};

/** Whether an item wants to be seen: `passive` ones can hide, `needs-attention` ones stand out. */
export type TrayItemStatus = "passive" | "active" | "needs-attention";

/** One app's tray icon, from its `org.kde.StatusNotifierItem`. */
export type TrayItem = {
  /** The item's bus name and object path together, which the controls take. */
  readonly key: string;
  readonly busName: string;
  readonly objectPath: string;
  readonly id: string;
  /** The app's name for the item, or its id when it has none. */
  readonly title: string;
  readonly tooltipTitle: string | null;
  readonly tooltipDescription: string | null;
  readonly status: TrayItemStatus;
  /** True when the item only has a menu, so clicking it should open the menu. */
  readonly itemIsMenu: boolean;
  /** A freedesktop icon name, the attention icon while the item needs attention. */
  readonly iconName: string | null;
  /** An extra folder to look `iconName` up in, for apps that ship their own icons. */
  readonly iconThemePath: string | null;
  /** The icon as pixels, in each size the app sent, for apps without an icon name. */
  readonly iconPixmaps: ReadonlyArray<TrayPixmap>;
  /** The item's `com.canonical.dbusmenu` object, or null without a menu. */
  readonly menuPath: string | null;
};

/** One entry in an item's menu, from its `com.canonical.dbusmenu` layout. */
export type TrayMenuItem = {
  readonly id: number;
  readonly kind: "standard" | "separator";
  /** The label with its mnemonic underscores removed. */
  readonly label: string;
  readonly enabled: boolean;
  readonly iconName: string | null;
  /** A PNG image of the icon, for entries without an icon name. */
  readonly iconData: Uint8Array | null;
  readonly toggleType: "checkmark" | "radio" | null;
  readonly toggleState: "off" | "on" | "indeterminate" | null;
  /** True when the entry opens a submenu, even if its children aren't loaded yet. */
  readonly hasSubmenu: boolean;
  readonly children: ReadonlyArray<TrayMenuItem>;
};

/** Reads one property, or undefined when it's missing or isn't the shape the spec gives it. */
function propertyOf<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  const decode = Schema.decodeUnknownOption(schema);
  return (value: unknown): S["Type"] | undefined => Option.getOrUndefined(decode(value));
}

const stringProperty = propertyOf(Schema.String);
const booleanProperty = propertyOf(Schema.Boolean);
const pixmapsProperty = propertyOf(
  Schema.Array(Schema.Tuple([Schema.Int, Schema.Int, Schema.Uint8Array])),
);
// Only the tooltip's text is shown, so its icon can be anything.
const tooltipProperty = propertyOf(
  Schema.Tuple([Schema.String, Schema.Unknown, Schema.String, Schema.String]),
);
export const decodeProperties = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Unknown),
);

/**
 * An item's properties. The spec makes every one optional, and apps leave out the ones they
 * don't use, or send some in the wrong shape, which reads as left out rather than losing the
 * whole item.
 */
type ItemProperties = {
  readonly Id: string | undefined;
  readonly Title: string | undefined;
  readonly Status: string | undefined;
  readonly ItemIsMenu: boolean | undefined;
  readonly IconName: string | undefined;
  readonly IconThemePath: string | undefined;
  readonly IconPixmap: ReadonlyArray<readonly [number, number, Uint8Array]> | undefined;
  readonly AttentionIconName: string | undefined;
  readonly AttentionIconPixmap: ReadonlyArray<readonly [number, number, Uint8Array]> | undefined;
  readonly ToolTip: readonly [string, unknown, string, string] | undefined;
  readonly Menu: string | undefined;
};

export function itemProperties(properties: { readonly [name: string]: unknown }): ItemProperties {
  return {
    Id: stringProperty(properties["Id"]),
    Title: stringProperty(properties["Title"]),
    Status: stringProperty(properties["Status"]),
    ItemIsMenu: booleanProperty(properties["ItemIsMenu"]),
    IconName: stringProperty(properties["IconName"]),
    IconThemePath: stringProperty(properties["IconThemePath"]),
    IconPixmap: pixmapsProperty(properties["IconPixmap"]),
    AttentionIconName: stringProperty(properties["AttentionIconName"]),
    AttentionIconPixmap: pixmapsProperty(properties["AttentionIconPixmap"]),
    ToolTip: tooltipProperty(properties["ToolTip"]),
    Menu: stringProperty(properties["Menu"]),
  };
}

const MenuItemProperties = Schema.Struct({
  type: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
  visible: Schema.optional(Schema.Boolean),
  "icon-name": Schema.optional(Schema.String),
  "icon-data": Schema.optional(Schema.Uint8Array),
  "toggle-type": Schema.optional(Schema.String),
  "toggle-state": Schema.optional(Schema.Int),
  "children-display": Schema.optional(Schema.String),
});

/** One node of a `GetLayout` reply: its id, its properties and its child nodes. */
type MenuNode = readonly [
  id: number,
  properties: typeof MenuItemProperties.Type,
  children: ReadonlyArray<MenuNode>,
];
const MenuNode = Schema.Tuple([
  Schema.Int,
  MenuItemProperties,
  Schema.Array(Schema.suspend((): Schema.Codec<MenuNode> => MenuNode)),
]);

export const decodeMenuLayout = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Int, MenuNode]));

/**
 * The bus name and object path in a watcher entry or item key, `:1.42/StatusNotifierItem`. Some
 * watchers list items by bus name alone, which means the default path.
 */
export function itemAddress(entry: string): {
  readonly busName: string;
  readonly objectPath: string;
} {
  const slash = entry.indexOf("/");

  if (slash === -1) {
    return { busName: entry, objectPath: DEFAULT_ITEM_PATH };
  }

  return { busName: entry.slice(0, slash), objectPath: entry.slice(slash) };
}

/** The key for a watcher entry, which has the object path even when the entry doesn't. */
export function itemKey(entry: string): string {
  const { busName, objectPath } = itemAddress(entry);
  return `${busName}${objectPath}`;
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

/** The tray item at `address` from its unpacked `org.kde.StatusNotifierItem` properties. */
export function trayItem(
  address: { readonly busName: string; readonly objectPath: string },
  properties: ItemProperties,
): TrayItem {
  const status = itemStatus(properties.Status);
  const needsAttention = status === "needs-attention";
  const id = properties.Id ?? "";
  const attentionPixmaps = validPixmaps(properties.AttentionIconPixmap);
  const pixmaps =
    needsAttention && attentionPixmaps.length > 0
      ? attentionPixmaps
      : validPixmaps(properties.IconPixmap);
  const menuPath = nonEmpty(properties.Menu);

  return {
    key: `${address.busName}${address.objectPath}`,
    busName: address.busName,
    objectPath: address.objectPath,
    id,
    title: nonEmpty(properties.Title) ?? id,
    tooltipTitle: nonEmpty(properties.ToolTip?.[2]),
    tooltipDescription: nonEmpty(properties.ToolTip?.[3]),
    status,
    itemIsMenu: properties.ItemIsMenu ?? false,
    iconName:
      (needsAttention ? nonEmpty(properties.AttentionIconName) : null) ??
      nonEmpty(properties.IconName),
    iconThemePath: nonEmpty(properties.IconThemePath),
    iconPixmaps: pixmaps,
    menuPath: menuPath === "/" ? null : menuPath,
  };
}

/** The pixmaps whose pixels fill their size, leaving out empty or truncated ones. */
function validPixmaps(
  pixmaps: ReadonlyArray<readonly [number, number, Uint8Array]> | undefined,
): ReadonlyArray<TrayPixmap> {
  return (pixmaps ?? []).flatMap(([width, height, bytes]) =>
    width > 0 && height > 0 && bytes.length === width * height * 4
      ? [{ width, height, bytes }]
      : [],
  );
}

function itemStatus(status: string | undefined): TrayItemStatus {
  switch (status) {
    case "Passive":
      return "passive";
    case "NeedsAttention":
      return "needs-attention";
    default:
      return "active";
  }
}

/**
 * The visible entries of a `GetLayout` reply's nodes, at every level, without separators at the
 * start or end or next to each other, which hidden entries and apps' own menus can leave behind.
 */
export function menuItems(nodes: ReadonlyArray<MenuNode>): ReadonlyArray<TrayMenuItem> {
  const items: Array<TrayMenuItem> = [];

  for (const [id, properties, children] of nodes) {
    if (properties.visible === false) {
      continue;
    }

    const kind = properties.type === "separator" ? "separator" : "standard";

    if (kind === "separator" && (items.length === 0 || items.at(-1)?.kind === "separator")) {
      continue;
    }

    const toggleType = toggleTypeOf(properties["toggle-type"]);
    const iconData = properties["icon-data"];
    const visibleChildren = menuItems(children);

    items.push({
      id,
      kind,
      label: unescapeMnemonics(properties.label ?? ""),
      enabled: properties.enabled ?? true,
      iconName: nonEmpty(properties["icon-name"]),
      iconData: iconData === undefined || iconData.length === 0 ? null : iconData,
      toggleType,
      toggleState: toggleType === null ? null : toggleStateOf(properties["toggle-state"]),
      hasSubmenu: properties["children-display"] === "submenu" || visibleChildren.length > 0,
      children: visibleChildren,
    });
  }

  if (items.at(-1)?.kind === "separator") {
    items.pop();
  }

  return items;
}

function toggleTypeOf(toggleType: string | undefined): TrayMenuItem["toggleType"] {
  if (toggleType === "checkmark" || toggleType === "radio") {
    return toggleType;
  }

  return null;
}

/** dbusmenu's `toggle-state`: 0 is off, 1 is on, and anything else, its default, indeterminate. */
function toggleStateOf(toggleState: number | undefined): TrayMenuItem["toggleState"] {
  switch (toggleState) {
    case 0:
      return "off";
    case 1:
      return "on";
    default:
      return "indeterminate";
  }
}

/** Removes GTK-style mnemonic underscores, `_Open` to `Open`, keeping an escaped `__` as `_`. */
function unescapeMnemonics(label: string): string {
  return label.replaceAll(/__?/g, (match) => (match === "__" ? "_" : ""));
}
