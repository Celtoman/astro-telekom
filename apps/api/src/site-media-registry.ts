import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../generated';
import { mediaCropKey, type SiteImageProfile, type MediaDerivatives } from './editorial-media';
import { readSiteMediaPlacements, type SiteMediaSlot } from './site-media-placements';
import { assertSiteMediaManifest, type PublishedSiteMedia } from './site-media-manifest';
export type { PublishedSiteMedia } from './site-media-manifest';

export function siteImageProfile(slot: SiteMediaSlot): SiteImageProfile {
  if (slot === 'logo' || slot === 'schema.providerLogo') return 'logo';
  if (slot === 'schema.tariffImage') return 'tariff';
  return slot.includes('.cinema.') ? 'cinema' : 'artwork';
}

export async function captureSiteMedia(siteId: string, settings: unknown, client: Prisma.TransactionClient['mediaAsset']): Promise<PublishedSiteMedia> {
  const placements = readSiteMediaPlacements(settings);
  const slots = Object.keys(placements) as SiteMediaSlot[];
  if (!slots.length) return {};
  const rows = await client.findMany({
    where: { siteId, ready: true, id: { in: [...new Set(slots.map(slot => placements[slot]!.assetId))] } },
    select: { id: true, derivatives: true },
  });
  const assets = new Map(rows.map(row => [row.id, row.derivatives as unknown as MediaDerivatives]));
  const registry: PublishedSiteMedia = {};
  for (const slot of slots) {
    const { assetId, crop, alt } = placements[slot]!;
    const sizes = assets.get(assetId);
    const variants = sizes?.crops?.[mediaCropKey('body', crop, siteImageProfile(slot))];
    if (!variants?.length) throw new BadRequestException(`Для размещения ${slot} не готовы изображения.`);
    registry[slot] = { alt, variants: variants.map(v => ({
      src: '/media/editorial/' + v.key, sourceKey: v.key, sha256: v.sha256, width: v.width, height: v.height, bytes: v.bytes,
    })) };
  }
  assertSiteMediaManifest(registry);
  return registry;
}
