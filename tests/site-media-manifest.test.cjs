const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mediaCropKey } = require('../apps/api/dist/editorial-media.js');
const { captureSiteMedia } = require('../apps/api/dist/site-media-registry.js');
const { assertSiteMediaManifest } = require('../apps/api/dist/site-media-manifest.js');

const assetId = 'image-1';
const hash = 'a'.repeat(64);
const variant = { width: 224, height: 100, bytes: 301, sha256: hash, key: hash + '/' + hash + '.webp' };

test('site media capture batches ready site assets and freezes alt, crop and variants per placement', async () => {
  const logo = { assetId, alt: 'Логотип' };
  const art = { assetId, alt: 'Иллюстрация', crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } };
  const settings = { mediaPlacements: { logo, 'cityHome.hero': art } };
  const crops = {
    [mediaCropKey('body', undefined, 'logo')]: [variant],
    [mediaCropKey('body', art.crop, 'artwork')]: [{ ...variant, width: 100, height: 100 }],
  };
  const queries = [];
  const db = { findMany: async query => { queries.push(query); return [{ id: assetId, derivatives: { crops } }]; } };
  assert.deepEqual(await captureSiteMedia('s', {}, db), {});
  const snapshot = await captureSiteMedia('s', settings, db);
  assert.deepEqual(queries.map(q => q.where), [{ siteId: 's', ready: true, id: { in: [assetId] } }]);
  assert.equal(snapshot.logo.variants[0].src, '/media/editorial/' + variant.key);
  assert.equal(snapshot['cityHome.hero'].variants[0].width, 100);
  logo.alt = 'Новая подпись';
  assert.equal(snapshot.logo.alt, 'Логотип');
  await assert.rejects(captureSiteMedia('other', settings, { findMany: async () => [] }), /не готовы/);
  delete crops[mediaCropKey('body', art.crop, 'artwork')];
  await assert.rejects(captureSiteMedia('s', settings, db), /cityHome.hero/);
  assert.doesNotThrow(() => assertSiteMediaManifest(snapshot));
});

test('manifest rejects malformed artifact paths, hashes, byte lengths and duplicate widths', () => {
  const published = { ...variant, src: '/media/editorial/' + variant.key, sourceKey: variant.key };
  for (const change of [{ src: '/outside' }, { sha256: 'b'.repeat(64) }, { bytes: 0 }, { width: -1 }, { sourceKey: '../escape' }]) {
    assert.throws(() => assertSiteMediaManifest({ logo: { alt: '', variants: [{ ...published, ...change }] } }));
  }
  assert.throws(() => assertSiteMediaManifest({ logo: { alt: '', variants: [published, published] } }));
});
