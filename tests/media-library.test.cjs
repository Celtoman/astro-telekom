const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AdminMediaLibraryController } = require('../apps/api/dist/admin-media-library.controller.js');
const { mediaFilename } = require('../apps/api/dist/media-library-model.js');
const { readSiteMediaPlacements } = require('../apps/api/dist/site-media-placements.js');

const hash = 'a'.repeat(64);
const version = { key: hash + '/' + hash + '.webp', sha256: hash, width: 360, height: 180 };
const row = {
  filename: 'Дом.png',
  purpose: 'news',
  mimeType: 'image/png',
  width: 1024,
  height: 512,
  bytes: 5000,
  derivatives: { body: [version] },
};

test('media library scopes query and continuation to one site and returns a bounded page with thumbnails', async () => {
  const calls = [];
  const mediaAsset = {
    findFirst: async (args) => {
      calls.push(args);
      return args.where.id === 'last' ? { id: 'last', createdAt: new Date(1) } : null;
    },
    findMany: async (args) => {
      calls.push(args);
      return Array.from({ length: 25 }, (_, i) => ({ ...row, id: 'asset-' + i }));
    },
  };
  const controller = new AdminMediaLibraryController({ mediaAsset });
  const result = await controller.list('mine', '  Дом  ', 'news', 'last');
  assert.deepEqual(calls[0].where, { id: 'last', siteId: 'mine', ready: true });
  assert.equal(calls[1].where.siteId, 'mine');
  assert.deepEqual(calls[1].where.AND[0].OR.map(match => Object.keys(match)[0]),
    ['title', 'filename', 'caption', 'description', 'defaultAlt']);
  assert.ok(calls[1].where.AND[0].OR.every(match => Object.values(match)[0].contains === 'Дом'));
  assert.equal(calls[1].where.purpose, 'news');
  assert.equal(calls[1].take, 25);
  assert.equal(result.items.length, 24);
  assert.equal(result.nextCursor, 'asset-23');
  assert.match(
    result.items[0].thumbnailPath,
    /^\/admin\/sites\/mine\/news\/media\/asset-0\/file\?kind=body&variant=/,
  );
  await assert.rejects(controller.list('mine', '', 'unknown'), (e) => e.getStatus() === 400);
  await assert.rejects(controller.list('mine', '', undefined, 'foreign'), (e) => e.getStatus() === 400);
});

test('legacy filenames, mixed placements and invalid references', () => {
  assert.equal(mediaFilename('../folder/Логотип.png', hash, 'image/png'), 'Логотип.png');
  assert.equal(mediaFilename(undefined, hash, 'image/jpeg'), 'Изображение aaaaaaaaaaaa.jpg');
  assert.deepEqual(readSiteMediaPlacements({}), {});
  assert.throws(() => readSiteMediaPlacements({ mediaPlacements: { unknown: { assetId: 'id', alt: '' } } }));
  assert.throws(() =>
    readSiteMediaPlacements({ mediaPlacements: { logo: { assetId: 'id', alt: '', crop: { width: 10 } } } }),
  );
});

test('media placement save changes only this use, keeps old settings, validates site and rejects stale revision', async () => {
  const image = { assetId: 'asset-1', alt: 'Оборудование' };
  const other = { assetId: 'asset-1', alt: 'Другая подпись' };
  const originalSettings = {
    contactPhones: { corporatePhone: '111' },
    mediaPlacements: { 'cityHome.hero': other },
  };
  const site = { id: 's', workingRevision: 12, settings: structuredClone(originalSettings) };
  const calls = [];
  const db = {
    site: {
      findUnique: async () => structuredClone(site),
      updateMany: async ({ where, data }) => {
        assert.equal(where.workingRevision, site.workingRevision);
        site.settings = data.settings;
        return { count: 1 };
      },
    },
  };
  db.$transaction = (fn) => fn(db);
  const controller = new AdminMediaLibraryController(
    db,
    {
      prepareUse: async (siteId, value, kind, profile) => {
        calls.push({ siteId, kind, profile });
        if (value.assetId === 'foreign') throw new Error('Изображение не найдено');
      },
    },
    {
      recordWorkingRevision: async (_tx, revision) => {
        assert.deepEqual(revision.changedFields, ['settings.mediaPlacements.logo']);
        return { siteRevision: ++site.workingRevision };
      },
    },
  );
  const result = await controller.setPlacement(
    's',
    'logo',
    { expectedWorkingRevision: 12, value: image },
    { user: { id: 'u' } },
  );
  assert.equal(result.workingRevision, 13);
  assert.equal(calls[0].siteId, 's');
  assert.equal(calls[0].kind, 'body');
  assert.equal(calls[0].profile, 'logo');
  assert.deepEqual(site.settings.contactPhones, originalSettings.contactPhones);
  assert.deepEqual(result.placements['cityHome.hero'], other);
  assert.deepEqual(result.placements.logo, image);
  assert.deepEqual(originalSettings.mediaPlacements, { 'cityHome.hero': other });
  const same = await controller.setPlacement('s', 'logo', { expectedWorkingRevision: 13, value: image }, {});
  assert.equal(same.workingRevision, 13);
  await assert.rejects(
    controller.setPlacement('s', 'logo', { expectedWorkingRevision: 12, value: null }, {}),
    (e) => e.getStatus() === 409,
  );
  await assert.rejects(
    controller.setPlacement(
      's',
      'logo',
      { expectedWorkingRevision: 13, value: { assetId: 'foreign', alt: '' } },
      {},
    ),
    /Изображение не найдено/,
  );
  const reset = await controller.setPlacement('s', 'logo', { expectedWorkingRevision: 13, value: null }, {});
  assert.equal(reset.placements.logo, undefined);
  assert.deepEqual(reset.placements['cityHome.hero'], other);
});
