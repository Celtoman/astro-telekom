import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '../generated';
import { editorialPublicUrl } from './editorial-live-url';
import { mediaHash, type MediaVariant } from './editorial-media';
import type { PrismaService } from './prisma.service';
import { activeServing, readStoredProjection, servingPublicationProof } from './serving-publication-context';
import type { StaticMediaPublication } from './media-library-model';

type Link = { domain: string | null; src: string | null } | null;
type Site = { id: string; slug: string; domain: string | null };

/** Match precisely the three registries copied by the immutable static builder. */
function publishedVariant(assetId: string, siteId: string, allowed: string[]) {
  return Prisma.sql`CASE WHEN p."siteId" = ${siteId} AND p.status = 'SUCCEEDED' THEN
    jsonb_build_object('domain', p.catalog #>> '{site,domain}', 'src', (
    SELECT variant ->> 'src'
    FROM (
      SELECT item.value AS variants
      FROM jsonb_each(COALESCE(p.catalog #> '{editorial,media}', '{}'::jsonb) ||
                      COALESCE(p.catalog -> 'supportMedia', '{}'::jsonb)) item
      WHERE split_part(item.key, '|', 1) = ${assetId}
      UNION ALL
      SELECT slot.value -> 'variants'
      FROM jsonb_each(COALESCE(p.catalog #> '{site,mediaPlacements}', '{}'::jsonb)) slot
      JOIN "SitePublicationValidation" v ON v.id = p."validationId" AND v."siteId" = p."siteId"
      WHERE v."sourceSnapshot" #>> ARRAY['site','settings','mediaPlacements',slot.key,'assetId'] = ${assetId}
    ) matched
    CROSS JOIN LATERAL jsonb_array_elements(matched.variants) variant
    WHERE variant ->> 'src' IN (SELECT jsonb_array_elements_text(${JSON.stringify(allowed)}::jsonb))
    ORDER BY (variant ->> 'width')::int DESC, variant ->> 'src'
    LIMIT 1
  )) END`;
}

export async function confirmStaticMedia(site: Site, candidate: StaticMediaPublication, artifactId: string) {
  const origin = editorialPublicUrl(site.domain, '');
  if (!origin || process.env.REBUILD_PROVIDER !== 'static') return false;
  try {
    const base = new URL(process.env.STATIC_PUBLICATION_URL || '');
    const token = process.env.ADMIN_API_TOKEN;
    if (!token || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) return false;
    const response = await fetch(base.href.replace(/\/$/, '') + '/media/verify-static', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'x-admin-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ ...candidate, siteId: site.id, origin, artifactId }),
    });
    return response.status === 200 && (await response.json() as { verified?: unknown })?.verified === true;
  } catch { return false; }
}

export async function mediaLibraryPublicUrl(prisma: PrismaService, site: Site, id: string, variants: MediaVariant[],
  staticPublication: StaticMediaPublication | null) {
  if (process.env.REBUILD_PROVIDER !== 'static') return null;
  const prefix = mediaHash(site.id) + '/';
  const allowed = variants.filter(v => /^[a-f0-9]{64}$/.test(v.sha256) && v.key === prefix + v.sha256 + '.webp')
    .map(v => '/media/editorial/' + v.key);
  if (!allowed.length) return null;
  try {
    const active = await activeServing();
    if (active.siteId !== site.id || active.siteSlug !== site.slug || !active.artifactId || !/^[a-f0-9]{64}$/.test(active.artifactId)) return null;
    const selection = publishedVariant(id, site.id, allowed);
    const exact = async () => {
      const [row] = await prisma.$queryRaw<{ link: Link }[]>`
        SELECT ${selection} AS link FROM "SitePublication" p WHERE p.id = ${active.publicationId}`;
      return row?.link ?? null;
    };
    const stored = await readStoredProjection<Link>(prisma, site.slug, selection, exact, Prisma.empty, active);
    let link: Link;
    if (stored) link = stored.data;
    else {
      await servingPublicationProof(prisma, site.slug, active);
      link = await exact();
    }
    if (!link) return null;
    let path = link.src && allowed.includes(link.src) ? link.src : null;
    if (!path && staticPublication && (staticPublication.artifactId === active.artifactId ||
        await confirmStaticMedia({ ...site, domain: link.domain }, staticPublication, active.artifactId))) {
      path = staticPublication.path;
    }
    return path ? editorialPublicUrl(link.domain, '/__publication_assets/' + active.artifactId + path) : null;
  } catch (error) {
    if (error instanceof ServiceUnavailableException || error instanceof NotFoundException) return null;
    throw error;
  }
}
