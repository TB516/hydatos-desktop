import { useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import type * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkPicture, GtkStack, GtkStackPage } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useRef, useState } from "react";
import { wallpaperImage } from "../../state/wallpaper.ts";
import type { Wallpaper, WallpaperFit } from "../../state/wallpaper.ts";
import { theme } from "../theme.ts";

const backdrop = css`
  background-color: ${theme.lockBg};
`;

const contentFits = {
  cover: Gtk.ContentFit.COVER,
  contain: Gtk.ContentFit.CONTAIN,
  fill: Gtk.ContentFit.FILL,
} satisfies Record<WallpaperFit, Gtk.ContentFit>;

const CROSSFADE_MS = 500;

/** What one of the surface's layers shows: a loaded image, a color, or just the backdrop. */
type Layer =
  | {
      readonly kind: "image";
      readonly path: string;
      readonly texture: Gdk.Texture;
      readonly fit: WallpaperFit;
    }
  | { readonly kind: "color"; readonly color: string }
  | { readonly kind: "backdrop" };

const backdropLayer: Layer = { kind: "backdrop" };

/**
 * `wallpaper` filling the space over the dark lock background, which also shows with no
 * wallpaper, behind a solid color's transparency, while an image decodes and when it can't be
 * shown. Images decode off the main thread, and changing the wallpaper crossfades from the old
 * one once the new one is loaded, unless `instant` is set, like while its window is still hidden.
 * A slower load of a wallpaper that's since been changed never shows. `onLoad` runs once the
 * first wallpaper is ready to show, or has failed to load.
 */
export function WallpaperSurface(props: {
  wallpaper: Wallpaper | null;
  instant?: boolean;
  onLoad?: () => void;
}) {
  const texture = useAtomValue(wallpaperImage(props.wallpaper));
  const [layers, setLayers] = useState<ReadonlyArray<Layer>>([]);
  const stackRef = useRef<Gtk.Stack | null>(null);
  const loaded = targetLayer(props.wallpaper, texture);
  // While the first image decodes, the backdrop shows, so the image crossfades in over it.
  const target = loaded ?? (layers.length === 0 ? backdropLayer : null);
  const shown = layers.at(-1);
  const isLoaded = loaded !== null;
  const { onLoad } = props;

  // Set while rendering, so a new wallpaper never shows a frame of the old one's settings.
  if (target !== null && (shown === undefined || !sameLayer(shown, target))) {
    setLayers((current) => [
      ...current.filter((layer) => layerName(layer) !== layerName(target)),
      target,
    ]);
  }

  useEffect(() => {
    if (isLoaded) {
      onLoad?.();
    }
  }, [isLoaded, onLoad]);

  // The faded-out layers go once the crossfade is over. With animations off, there's none.
  useEffect(() => {
    if (layers.length > 1 && stackRef.current?.getTransitionRunning() !== true) {
      setLayers((current) => current.slice(-1));
    }
  }, [layers]);

  return (
    <GtkStack
      ref={stackRef}
      visibleChildName={shown === undefined ? null : layerName(shown)}
      transitionType={
        props.instant === true ? Gtk.StackTransitionType.NONE : Gtk.StackTransitionType.CROSSFADE
      }
      transitionDuration={CROSSFADE_MS}
      hexpand
      vexpand
      canTarget={false}
      cssClasses={[backdrop]}
      onNotifyTransitionRunning={(running) => {
        if (!running) {
          setLayers((current) => current.slice(-1));
        }
      }}
    >
      {layers.map((layer) => (
        <GtkStackPage key={layerName(layer)} name={layerName(layer)}>
          <LayerView layer={layer} />
        </GtkStackPage>
      ))}
    </GtkStack>
  );
}

function LayerView(props: { layer: Layer }) {
  const { layer } = props;

  if (layer.kind === "image") {
    return <GtkPicture paintable={layer.texture} contentFit={contentFits[layer.fit]} canShrink />;
  }

  // The style prop reuses one rule per widget, so changing colors never piles up CSS classes.
  return (
    <GtkBox
      style={layer.kind === "color" ? { backgroundColor: layer.color } : null}
      hexpand
      vexpand
    />
  );
}

/** The layer `wallpaper` shows, or null while its image loads. */
function targetLayer(
  wallpaper: Wallpaper | null,
  texture: AsyncResult.AsyncResult<Gdk.Texture | null>,
): Layer | null {
  if (wallpaper === null) {
    return backdropLayer;
  }

  if (wallpaper.kind === "color") {
    return wallpaper;
  }

  if (!AsyncResult.isSuccess(texture)) {
    return null;
  }

  if (texture.value === null) {
    return backdropLayer;
  }

  return { kind: "image", path: wallpaper.path, texture: texture.value, fit: wallpaper.fit };
}

/** Its stack page's name. A new fit, or the same file loaded again, changes a layer in place. */
function layerName(layer: Layer): string {
  switch (layer.kind) {
    case "image":
      return `image:${layer.path}`;
    case "color":
      return `color:${layer.color}`;
    case "backdrop":
      return "backdrop";
  }
}

function sameLayer(a: Layer, b: Layer): boolean {
  if (a.kind === "image" && b.kind === "image") {
    return a.path === b.path && a.texture === b.texture && a.fit === b.fit;
  }

  return layerName(a) === layerName(b);
}
