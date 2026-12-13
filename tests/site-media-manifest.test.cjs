const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mediaCropKey, SITE_IMAGE_WIDTHS } = require('../apps/api/dist/editorial-media.js');
const { captureSiteMedia, siteImageProfile } = require('../apps/api/dist/site-media-registry.js');
const { assertSiteMediaManifest } = require('../apps/api/dist/site-media-manifest.js');
const { readSiteMediaPlacements } = require('../apps/api/dist/site-media-placements.js');
const { EditorialMediaService } = require('../apps/api/dist/editorial-media.service.js');
const { AdminMediaLibraryController } = require('../apps/api/dist/admin-media-library.controller.js');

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

test('schema slots freeze separate publisher, provider and exact 1200 px tariff variants', async () => {
  const mediaPlacements = {
    logo: { assetId: 'publisher', alt: 'Издатель' },
    'schema.providerLogo': { assetId: 'provider', alt: 'Провайдер' },
    'schema.tariffImage': { assetId: 'tariff', alt: 'Тарифы' },
  };
  assert.equal(siteImageProfile('schema.providerLogo'), 'logo');
  assert.equal(siteImageProfile('schema.tariffImage'), 'tariff');
  assert.deepEqual(SITE_IMAGE_WIDTHS.tariff, [1200]);
  const logoKey = mediaCropKey('body', undefined, 'logo');
  const tariffKey = mediaCropKey('body', undefined, 'tariff');
  const square = { ...variant, width: 1200, height: 1200 };
  const findMany = async () => [
    { id: 'publisher', derivatives: { crops: { [logoKey]: [variant] } } },
    { id: 'provider', derivatives: { crops: { [logoKey]: [{ ...variant, width: 448 }] } } },
    { id: 'tariff', derivatives: { crops: { [tariffKey]: [square] } } },
  ];
  const snapshot = await captureSiteMedia('s', { mediaPlacements }, { findMany });
  assert.equal(snapshot.logo.variants[0].width, 224);
  assert.equal(snapshot['schema.providerLogo'].variants[0].width, 448);
  const tariff = snapshot['schema.tariffImage'];
  assert.equal(tariff.variants[0].height, 1200);
  for (const change of [{ height: 1199 }, { width: 1199 }, { width: 600, height: 600 }]) {
    const variants = [{ ...tariff.variants[0], ...change }];
    assert.throws(() => assertSiteMediaManifest({ 'schema.tariffImage': { ...tariff, variants } }), /1200/);
  }
  square.width = 1201;
  await assert.rejects(captureSiteMedia('s', { mediaPlacements }, { findMany }), /1200/);
  assert.equal(tariff.variants[0].width, 1200);
});

test('tariff placement rejects crop and wrong source dimensions before writing a working revision', async () => {
  const slot = 'schema.tariffImage';
  const value = { assetId, alt: 'Тарифы' };
  const cropped = { ...value, crop: { x: 0, y: 0, width: 1, height: 1 } };
  assert.throws(() => readSiteMediaPlacements({ mediaPlacements: { [slot]: cropped } }));
  const db = { $transaction: () => assert.fail('Unexpected write') };
  const service = new EditorialMediaService(db);
  const controller = new AdminMediaLibraryController(db, service, {});
  const place = image => controller.setPlacement('s', slot, { expectedWorkingRevision: 1, value: image }, {});
  await assert.rejects(place(cropped), e => e.getStatus() === 400);
  for (const [width, height] of [[1200, 900], [900, 1200], [2400, 2400], [600, 600]]) {
    service.get = async () => ({ id: assetId, width, height });
    await assert.rejects(place(value), e => e.getStatus() === 400 && /1200/.test(e.message));
  }
});
