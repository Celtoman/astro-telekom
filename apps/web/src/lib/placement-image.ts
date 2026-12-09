import defaults from '../data/home-image-variants.json' with { type: 'json' };
import type { PublishedSiteMedia } from '../../../api/src/site-media-manifest.ts';
import type { SiteMediaSlot } from '../../../api/src/site-media-placements.ts';

interface Variant { src: string; width: number; height: number }
const rasterVariants: Record<string, Variant[]> = defaults;

export function staticImageVariants(path: string) {
  return rasterVariants[path];
}

export interface ImagePlacementOptions {
  asset?: (src: string) => string;
  mediaPlacements?: PublishedSiteMedia;
}

export function placementImage(slot: SiteMediaSlot, path: string, alt: string, options: ImagePlacementOptions) {
  const use = options.mediaPlacements?.[slot];
  const variants = use?.variants ?? rasterVariants[path];
  const url = options.asset ?? ((src: string) => src);
  return {
    src: url(variants?.[0]?.src ?? path),
    alt: use?.alt ?? alt,
    srcset: variants?.map(v => `${url(v.src)} ${v.width}w`).join(', '),
    dimensions: variants?.at(-1),
  };
}
