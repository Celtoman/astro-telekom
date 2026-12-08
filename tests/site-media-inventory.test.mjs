import test from 'node:test';
import assert from 'node:assert/strict';
import { importSiteMedia } from '../scripts/import-site-media-library.mjs';
import { inventorySiteMedia, digest } from '../scripts/site-media-inventory.mjs';

const icon = '/images/general-home/cinema-ivi.svg';
const path = '/images/account/v1/app-screen-ebba0b7b3ccd1ae5.jpg';
const catalog = {
  site: { slug: 'site' },
  routes: [{ path: '/', kind: 'HOME' }],
  boxes: [
    { src: icon },
    { image: path },
    { assetId: 'editorial' },
    { src: 'https://remote.test/image?id=private' },
  ],
};
const pages = {
  artifactId: 'f'.repeat(64),
  pages: [
    {
      path: '/',
      kind: 'HOME',
      status: 200,
      images: [icon, '/media/editorial/photo.webp'],
      alts: { [icon]: ['Иви'] },
    },
  ],
};

test('classifies tracked files, aliases, trusted SVGs, responsive candidates and historic media independently', async () => {
  const inventory = await inventorySiteMedia({ catalog, pages });
  assert.equal(inventory.counts.unclassified, undefined);
  const files = new Map(inventory.staticFiles.map((row) => [row.path, row]));
  assert.equal(files.get(icon).role, 'content-vector');
  assert.deepEqual(files.get(icon).pages, ['/']);
  assert.equal(files.get(icon).fields['boxes[].src'], 1);
  assert.equal(
    files.get('/images/general-home/cinema-compact-premier.svg').original,
    '/images/general-home/cinema-premier.svg',
  );
  assert.equal(
    files.get('/images/home-variants/domru-logo-112.webp').original,
    '/images/figma/domru-logo.png',
  );
  assert.equal(files.get('/images/account/v1/important-bulb.png').role, 'interface-icon');
  assert.equal(
    files.get('/images/support/v1/1310-4993-img-group2-ed8554be2dfea0cb02942610.svg').role,
    'unused-design-export',
  );
  assert.equal(inventory.originals.find((r) => r.paths.includes(path)).paths.length, 2);
  const vector = inventory.originals.find((r) => r.paths.includes(icon));
  assert.equal(vector.defaultAlt, 'Иви');
  assert.equal(vector.title, 'Иви');
  assert.equal(vector.staticPublication.pagePath, '/');
  assert.deepEqual(inventory.editorialAssetIds, ['editorial']);
  assert.equal(inventory.editorial[0].source, '/media/editorial/photo.webp');
  assert.equal(inventory.external[0].source, 'https://remote.test/image');
  assert.equal(inventory.historicalNewsUrls.length, 6);
  assert.equal(inventory.missing.length, 0);
  assert.equal(new Set(inventory.staticFiles.map((r) => r.path)).size, inventory.staticFiles.length);
});

function statefulApi() {
  const existing = { id: 'editorial', sha256: 'b'.repeat(64), title: 'Название владельца' };
  const assets = [existing],
    writes = [];
  let failNext = false;
  return {
    assets,
    writes,
    failOnce() {
      failNext = true;
    },
    api: async (url, options = {}) => {
      if (!options.method) {
        if (url === '/admin/sites?summary=true') return [{ slug: 'site', id: 's' }];
        if (url.endsWith('/placements'))
          return { workingRevision: 42, placements: { logo: { assetId: 'keep' } } };
        if (url.endsWith('/publication-state'))
          return { publishedRevision: 40, rebuild: { publishedPublicationId: 'old' } };
        const q = new URL(url, 'https://local.test');
        if (q.pathname.startsWith('/admin/sites/s/media-library/')) {
          const row = assets.find((asset) => asset.id === q.pathname.split('/').at(-1));
          assert.ok(row);
          return { ...row, staticPublication: row.staticPublication ?? null };
        }
        assert.equal(q.pathname, '/admin/sites/s/media-library');
        const cursor = q.searchParams.get('after'),
          start = cursor ? assets.findIndex((a) => a.id === cursor) + 1 : 0;
        const item = assets[start];
        return { items: item ? [item] : [], nextCursor: start + 1 < assets.length ? item.id : null };
      }
      if (options.method === 'PATCH') {
        assert.match(url, /\/static-publication$/);
        const row = assets.find((asset) => asset.id === url.split('/').at(-2));
        row.staticPublication = options.body;
        return row.staticPublication;
      }
      assert.equal(options.method, 'POST');
      const file = options.body.get('file'),
        bytes = Buffer.from(await file.arrayBuffer());
      if (failNext && writes.length === 1) {
        failNext = false;
        throw Error('temporary');
      }
      const asset = {
        id: 'new-' + assets.length,
        sha256: digest(bytes),
        bytes: bytes.length,
        mimeType: file.type,
      };
      writes.push(url);
      assets.push(asset);
      return asset;
    },
  };
}

test('library-only import resumes after interruption, reuses every ID and never changes placements or metadata', async () => {
  const all = await inventorySiteMedia({ catalog, pages });
  const inventory = {
    ...all,
    originals: all.originals.filter((r) => r.paths.includes(path) || r.paths.includes(icon)),
  };
  const { api, assets, writes, failOnce } = statefulApi();
  const opts = { inventory, api, siteId: 's' };
  const dry = await importSiteMedia(opts);
  assert.equal(dry.pending, 2);
  assert.equal(writes.length, 0);
  assert.deepEqual(dry.editorialMissing, []);
  failOnce();
  await assert.rejects(importSiteMedia({ ...opts, apply: true }), /temporary/);
  const first = await importSiteMedia({ ...opts, apply: true });
  assert.equal(first.uploads, 1);
  assert.equal(first.existing, 1);
  assert.equal(writes.filter((p) => p.includes('/import-vector?')).length, 1);
  assert.equal(
    new URL(
      writes.find((p) => p.includes('/import-vector?')),
      'https://test',
    ).searchParams.get('defaultAlt'),
    'Иви',
  );
  assert.equal(first.proofWrites, 1);
  assert.deepEqual(first.before, first.after);
  const second = await importSiteMedia({ ...opts, apply: true });
  assert.equal(second.uploads, 0);
  assert.equal(second.existing, 2);
  assert.equal(second.proofWrites, 0);
  assert.deepEqual(
    second.rows.map((r) => r.assetId),
    first.rows.map((r) => r.assetId),
  );
  assert.equal(writes.length, 2);
  assert.equal(assets[0].title, 'Название владельца');
  await assert.rejects(importSiteMedia({ ...opts, siteId: 'other', apply: true }), /не соответствует/);
  await assert.rejects(
    importSiteMedia({ ...opts, inventory: { ...inventory, editorialAssetIds: ['absent'] }, apply: true }),
    /неучтённые/,
  );
  const missing = await inventorySiteMedia({
    catalog: { ...catalog, extra: { image: '/images/missing.png' } },
    pages,
  });
  assert.equal(missing.missing[0].source, '/images/missing.png');
  await assert.rejects(importSiteMedia({ ...opts, inventory: missing, apply: true }), /неучтённые/);
  assert.equal(writes.length, 2);
});
