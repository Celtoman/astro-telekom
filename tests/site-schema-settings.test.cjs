const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AdminSiteSchemaController } = require('../apps/api/dist/admin-site-schema.controller.js');
const { AdminTokenGuard } = require('../apps/api/dist/admin-token.guard.js');
const { SiteCatalogService } = require('../apps/api/dist/site-catalog.service.js');
const { validatePublicationSource } = require('../apps/api/dist/publication-validation.js');
const { parseSchemaSettings, readSchemaSettings, schemaSettingsDefaults } = require('../apps/api/dist/site-schema-settings.js');
const { sitePublicDisplayDefaults } = require('../apps/api/dist/site-public-display.js');
const { publicationSource, city } = require('./helpers/publication-source.cjs');

test('legacy catalogs get separate publisher and provider settings without copying the footer or domain', () => {
  const display = sitePublicDisplayDefaults();
  const schema = readSchemaSettings({ publicDisplay: display });
  assert.equal(schema.siteName, 'Тарифы Дом.ру');
  assert.equal(schema.alternateName, '');
  assert.equal(schema.ownerEmail, '');
  assert.match(schema.ownerLegalName, /Кочергин Александр Андреевич/);
  assert.ok(display.footerLegalText.includes(schema.ownerInn));
  assert.ok(display.footerLegalText.includes(schema.ownerOgrnip));
  assert.equal(schema.providerBrand, 'Дом.ру');
  assert.equal(schema.providerLegalName, 'АО «ЭР-Телеком Холдинг»');
  assert.deepEqual(schema.providerSameAs, []);
  assert.deepEqual(parseSchemaSettings(schema), schema);
  schema.providerSameAs.push('https://ok.ru/domru');
  assert.deepEqual(readSchemaSettings(null).providerSameAs, []);
});

test('schema rejects malformed and unknown fields including JSON-LD, duplicate links and invalid checksums', () => {
  const good = schemaSettingsDefaults();
  for (const change of [
    { siteName: '  ' }, { alternateName: null }, { ownerName: undefined },
    { description: '<script>test</script>' }, { description: 'a'.repeat(501) }, { siteName: '{CITY_NAME}' },
    { ownerInn: '165038398335' }, { ownerOgrnip: '323169000159137' }, { ownerInn: 165038398334 },
    { ownerEmail: 'info@' }, { ownerEmail: 'hello@example.org\nBcc: spam@example.org' },
    { providerUrl: 'javascript:alert(1)' }, { providerUrl: 'https://name:password@dom.ru/' },
    { providerSameAs: 'https://ok.ru/domru' }, { providerSameAs: ['http://ok.ru/domru'] },
    { providerSameAs: ['https://ok.ru/domru', 'https://ok.ru/domru'] },
    { providerSameAs: ['https://t.me/'] }, { providerSameAs: Array(21).fill('https://ok.ru/domru') },
    { '@graph': [] }, { connectionPhone: '78005557244' }, { footerLegalText: 'x' },
  ]) {
    assert.throws(() => readSchemaSettings({ schema: { ...good, ...change } }), error => !!error.field);
  }
  for (const schema of [null, [], {}, false]) assert.throws(() => readSchemaSettings({ schema }));
  const input = { ...good, siteName: '  Новое имя  ', providerSameAs: ['https://ok.ru/domru'] };
  const result = parseSchemaSettings(input);
  assert.equal(result.siteName, 'Новое имя');
  result.providerSameAs.length = 0;
  assert.equal(input.providerSameAs.length, 1);
});

function fixture() {
  const site = {
    id: 's', workingRevision: 7, publishedRevision: 5,
    settings: {
      content: { text: 'Текст страницы' }, privateSetting: 'stored only',
      publicDisplay: sitePublicDisplayDefaults(), contactPhones: { corporatePhone: '78002228634' },
      mediaPlacements: { logo: { assetId: 'site-logo', alt: 'Логотип сайта' } },
    },
  };
  const revisions = [];
  const db = {
    $transaction: fn => fn(db),
    site: {
      findUnique: async ({ where }) => where.id === site.id ? structuredClone(site) : null,
      updateMany: async ({ where, data }) => {
        assert.deepEqual(where, { id: 's', workingRevision: site.workingRevision });
        site.settings = structuredClone(data.settings);
        return { count: 1 };
      },
    },
  };
  const controller = new AdminSiteSchemaController(db, {
    recordWorkingRevision: async (tx, revision) => {
      assert.equal(tx, db);
      revisions.push(revision);
      return { siteRevision: ++site.workingRevision };
    },
  });
  return { controller, site, revisions, db };
}

test('guarded schema API records a single attributed revision, preserves other namespaces and never publishes', async () => {
  const { controller, site, revisions } = fixture();
  assert.ok(Reflect.getMetadata('__guards__', AdminSiteSchemaController).includes(AdminTokenGuard));
  const before = structuredClone(site);
  const current = await controller.get('s');
  assert.deepEqual(current, { schema: schemaSettingsDefaults(), workingRevision: 7 });
  const schema = { ...current.schema, ownerEmail: 'team@example.org', providerSameAs: ['https://ok.ru/domru'] };
  const result = await controller.update('s', { schema, expectedWorkingRevision: 7 }, { user: { id: 'editor' } });
  assert.deepEqual(result, { schema, workingRevision: 8 });
  assert.deepEqual(await controller.get('s'), result);
  assert.equal(site.publishedRevision, 5);
  assert.deepEqual(site.settings, { ...before.settings, schema });
  assert.equal(revisions[0].actorId, 'editor');
  assert.deepEqual(revisions[0].previousSnapshot, before);
  assert.deepEqual(revisions[0].snapshot.settings, site.settings);
  assert.deepEqual(revisions[0].changedFields, ['settings.schema']);
  assert.deepEqual(await controller.update('s', { schema, expectedWorkingRevision: 8 }, {}), result);
  assert.equal(revisions.length, 1);
});

test('schema API rejects missing sites, stale versions, write races and unapproved fields without recording changes', async () => {
  const { controller, site, revisions, db } = fixture();
  const original = structuredClone(site);
  const schema = schemaSettingsDefaults();
  const reject = (body, status) => assert.rejects(controller.update('s', body, {}), e => e.getStatus() === status);
  await assert.rejects(controller.get('missing'), e => e.getStatus() === 404);
  await reject({ expectedWorkingRevision: 6, schema }, 409);
  await reject({ expectedWorkingRevision: '7', schema }, 400);
  await reject({ expectedWorkingRevision: 7, schema, settings: {} }, 400);
  await reject({ expectedWorkingRevision: 7, schema: { ...schema, ownerEmail: 'name' } }, 400);
  db.site.updateMany = async () => ({ count: 0 });
  await reject({ expectedWorkingRevision: 7, schema }, 409);
  assert.deepEqual(site, original);
  assert.deepEqual(revisions, []);
});

test('catalog reads the captured schema, never exposes private fields or changes legal pages and rejects corrupt data', () => {
  const source = publicationSource([city('kazan', ['giga'])]);
  const service = new SiteCatalogService({});
  const legacy = service.renderSource(source);
  assert.deepEqual(legacy.site.schema, schemaSettingsDefaults());
  const schema = { ...legacy.site.schema, ownerName: 'Имя для разметки', providerSameAs: ['https://ok.ru/domru'] };
  source.site.settings = { schema, privateSetting: 'stored only' };
  const catalog = service.renderSource(source);
  schema.ownerName = 'Следующий черновик';
  schema.providerSameAs.length = 0;
  assert.equal(catalog.site.schema.ownerName, 'Имя для разметки');
  assert.deepEqual(catalog.site.schema.providerSameAs, ['https://ok.ru/domru']);
  assert.deepEqual(catalog.site.publicDisplay, legacy.site.publicDisplay);
  assert.deepEqual(catalog.globalPages, legacy.globalPages);
  assert.equal(JSON.stringify(catalog).includes('stored only'), false);
  source.site.settings.schema = { ...schema, ownerInn: '0' };
  const { report, catalog: blocked } = validatePublicationSource(source, { appVersion: 'fixture', siteRevision: 4 },
    s => service.renderSource(s));
  assert.equal(report.outcome, 'BLOCKED');
  assert.ok(report.issues.some(issue => issue.message.includes('ИНН')));
  assert.equal(blocked, null);
});
