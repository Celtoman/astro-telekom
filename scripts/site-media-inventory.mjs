import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../', import.meta.url));
export const publicRoot = join(repository, 'apps/web/public');
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const formats = new Set(['.png', '.jpeg', '.jpg', '.webp', '.svg', '.ico', '.avif', '.gif']);
const raster = new Set(['.png', '.jpeg', '.jpg', '.webp']);
const readJson = async (path) => JSON.parse(await readFile(join(repository, path), 'utf8'));

export async function sourceBytes(root, path) {
  // Paths originate exclusively from a recursive directory walk, never from HTML or catalog values.
  const bytes = await readFile(join(root, path.slice(1)));
  // Git's canonical vector originals use LF. Windows autocrlf can expand them in a checkout.
  return path.endsWith('.svg') ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n')) : bytes;
}

async function* files(root, directory = '') {
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = directory + '/' + entry.name;
    if (entry.isDirectory()) yield* files(root, path);
    if (entry.isFile() && formats.has(extname(path).toLowerCase())) yield path;
  }
}

function referenceIndex(catalog, pages) {
  const sources = new Map(),
    assetIds = new Set();
  function ref(source) {
    if (!sources.has(source)) sources.set(source, { fields: new Map(), pages: new Set(), alts: new Set() });
    return sources.get(source);
  }
  function visit(value, field, key) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, field + '[]', key);
    } else if (value && typeof value === 'object') {
      for (const [url, alt] of [
        [value.src, value.alt],
        [value.image, value.imageAlt ?? value.alt],
      ]) {
        if (typeof url === 'string' && typeof alt === 'string' && alt.trim() && cleanUrl(url))
          ref(cleanUrl(url)).alts.add(alt.trim());
      }
      for (const [k, v] of Object.entries(value)) visit(v, field ? field + '.' + k : k, k);
    } else if (typeof value === 'string') {
      if (key === 'assetId' && value) assetIds.add(value);
      const urls =
        value.match(
          /(?:https?:\/\/|\/(?:images|media)\/)[^"'\\\s<>]*?\.(?:png|webp|svg|jpe?g|gif|avif|ico)(?=$|[\s?,#"'\\<>):])/gi,
        ) ?? [];
      if (/^(?:src|image|imageUrl|thumbnailUrl|coverUrl)$/i.test(key) && /^https?:\/\//i.test(value))
        urls.push(value);
      for (const url of new Set(urls)) {
        const source = cleanUrl(url);
        if (!source) continue;
        const { fields } = ref(source);
        fields.set(field, (fields.get(field) ?? 0) + 1);
      }
    }
  }
  visit(catalog, '', '');
  for (const page of pages?.pages ?? []) {
    for (const url of page.images) {
      const source = cleanUrl(url);
      if (source) ref(source).pages.add(page.path);
    }
    for (const [url, alts] of Object.entries(page.alts ?? {})) {
      const source = cleanUrl(url);
      if (source) for (const alt of alts) if (alt.trim()) ref(source).alts.add(alt.trim());
    }
  }
  return { sources, assetIds };
}

function cleanUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, 'https://inventory.invalid');
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.origin === 'https://inventory.invalid' ? url.pathname : url.origin + url.pathname;
  } catch {
    return null;
  }
}

export async function inventorySiteMedia({ catalog, pages, root = publicRoot }) {
  const [noncontent, vectors, homeVariants, historical] = await Promise.all([
    readJson('data/site-media-noncontent.json'),
    readJson('apps/api/src/assets/trusted-library-vectors.json'),
    readJson('apps/web/src/data/home-image-variants.json'),
    readJson('docs/research/evidence/news-migration/media-register.json'),
  ]);
  const roles = new Map();
  for (const [role, paths] of Object.entries(noncontent)) for (const path of paths) roles.set(path, role);
  const variants = new Map();
  for (const [source, versions] of Object.entries(homeVariants))
    for (const version of versions) variants.set(version.src, source);
  for (const key of ['amediateka', 'premier'])
    variants.set(
      '/images/general-home/cinema-compact-' + key + '.svg',
      '/images/general-home/cinema-' + key + '.svg',
    );
  const { sources, assetIds } = referenceIndex(catalog, pages);
  const staticFiles = [],
    catalogPaths = new Set();
  for await (const path of files(root)) {
    const bytes = await sourceBytes(root, path);
    const sha256 = digest(bytes);
    const extension = extname(path).toLowerCase();
    const role =
      roles.get(path) ??
      (variants.has(path)
        ? 'responsive-variant'
        : Object.hasOwn(vectors, path)
          ? 'content-vector'
          : raster.has(extension)
            ? 'content-raster'
            : 'unclassified');
    if (role === 'content-vector' && sha256 !== vectors[path])
      throw Error('Изменился проверенный SVG ' + path);
    const references = sources.get(path);
    staticFiles.push({
      path,
      role,
      sha256,
      bytes: bytes.length,
      ...(variants.has(path) && { original: variants.get(path) }),
      ...(references?.fields.size && { fields: Object.fromEntries(references.fields) }),
      ...(references?.pages.size && { pages: [...references.pages].sort() }),
      ...(references?.alts.size && { alts: [...references.alts].sort() }),
    });
    catalogPaths.add(path);
  }
  staticFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // A candidate may have multiple paths (e.g. site logo and a support export).
  const originals = new Map();
  for (const file of staticFiles.filter((file) => file.role.startsWith('content-'))) {
    if (!originals.has(file.sha256))
      originals.set(file.sha256, { sha256: file.sha256, paths: [], bytes: file.bytes, role: file.role });
    originals.get(file.sha256).paths.push(file.path);
  }
  for (const original of originals.values()) {
    const related = staticFiles.filter(
      (f) => original.paths.includes(f.path) || original.paths.includes(f.original),
    );
    const alts = [...new Set(related.flatMap((f) => f.alts ?? []))];
    if (alts.length === 1 && alts[0].length <= 500 && !/[{}<>\u0000-\u001f]/.test(alts[0])) {
      original.defaultAlt = alts[0];
      if (alts[0].length <= 160) original.title = alts[0];
    }
    // Prefer a linked original. If the page uses only responsive variants, select a real candidate from its markup.
    const observed = related
      .filter((f) => f.pages?.length)
      .sort(
        (a, b) =>
          Number(!original.paths.includes(a.path)) - Number(!original.paths.includes(b.path)) ||
          b.bytes - a.bytes,
      );
    if (observed.length && pages?.artifactId) {
      const f = observed[0];
      original.staticPublication = {
        artifactId: pages.artifactId,
        originalSha256: original.sha256,
        path: f.path,
        sha256: f.sha256,
        bytes: f.bytes,
        pagePath: f.pages[0],
      };
    }
  }
  const editorial = [],
    external = [],
    missing = [];
  for (const [source, refs] of sources) {
    if (catalogPaths.has(source)) continue;
    const item = { source, fields: Object.fromEntries(refs.fields), pages: [...refs.pages].sort() };
    if (source.startsWith('/media/editorial/')) editorial.push(item);
    else if (/^https?:\/\//.test(source)) external.push(item);
    else missing.push(item);
  }
  const routeKinds = {};
  for (const route of catalog.routes ?? []) routeKinds[route.kind] = (routeKinds[route.kind] ?? 0) + 1;
  const counts = {};
  for (const file of staticFiles) counts[file.role] = (counts[file.role] ?? 0) + 1;
  return {
    siteSlug: catalog.site?.slug,
    routeKinds,
    sampledPages: pages?.pages.map((p) => ({ path: p.path, kind: p.kind, status: p.status })) ?? [],
    counts,
    staticFiles,
    originals: [...originals.values()],
    editorial,
    editorialAssetIds: [...assetIds].sort(),
    editorialArticleCovers: (catalog.editorial?.articles ?? [])
      .filter((a) => a.cover?.assetId)
      .map((a) => ({
        assetId: a.cover.assetId,
        article: a.slug,
        articleTitle: a.title,
        alt: a.cover.alt ?? '',
      })),
    external,
    missing,
    // These URLs record the migration source. Some files appear multiple times. No requests to former hosts.
    historicalNewsUrls: [...new Set(historical.map((row) => cleanUrl(row.sourceUrl)).filter(Boolean))].sort(),
  };
}
