import type { PublishedNewsMediaVariant } from './news-types';
import { isSiteMediaSlot, isTariffImageSize, TARIFF_IMAGE_ERROR, type SiteMediaSlot } from './site-media-placements';

export type PublishedSiteMedia = Partial<Record<SiteMediaSlot, { alt: string; variants: PublishedNewsMediaVariant[] }>>;

export function assertSiteMediaManifest(raw: unknown): asserts raw is PublishedSiteMedia {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Некорректный реестр изображений сайта');
  for (const [slot, image] of Object.entries(raw)) {
    if (!isSiteMediaSlot(slot) || typeof image?.alt !== 'string' || !Array.isArray(image.variants) || !image.variants.length) {
      throw new Error('Некорректное размещение изображения сайта');
    }
    let previousWidth = 0;
    for (const v of image.variants) {
      if (!v || typeof v.sourceKey !== 'string' || !/^[a-f0-9]{64}\/[a-f0-9]{64}\.webp$/.test(v.sourceKey)
        || v.src !== '/media/editorial/' + v.sourceKey || v.sha256 !== v.sourceKey.slice(65, -5)
        || ![v.width, v.height, v.bytes].every(n => Number.isSafeInteger(n) && n > 0)
        || v.bytes > 10 * 1024 * 1024 || v.width <= previousWidth) throw new Error('Повреждён вариант изображения сайта');
      previousWidth = v.width;
    }
    if (slot === 'schema.tariffImage' && (image.variants.length !== 1 || !isTariffImageSize(image.variants[0]))) {
      throw new Error(TARIFF_IMAGE_ERROR);
    }
  }
}
