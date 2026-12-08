const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaultMetrikaConfig, parseMetrikaConfig, METRIKA_EVENT_IDS } = require('../apps/api/dist/metrika-model');
const { SiteCatalogService } = require('../apps/api/dist/site-catalog.service');
const { MetrikaSettingsService } = require('../apps/api/dist/metrika-settings.service');
const { officialSiteSource } = require('./helpers/official-site-source.cjs');

test('managed Metrika preserves all 20 Boolean flags and rejects unknown goals or malformed counter IDs', () => {
  const draft = defaultMetrikaConfig();
  assert.equal(draft.enabled, false);
  assert.equal(new Set(METRIKA_EVENT_IDS).size, 20);
  assert.deepEqual(Object.values(draft.events), Array(20).fill(true));
  for (const id of METRIKA_EVENT_IDS) {
    const specific = { ...draft, events: { ...draft.events, [id]: false } };
    assert.deepEqual(parseMetrikaConfig(specific), specific);
    assert.deepEqual(Object.values(draft.events), Array(20).fill(true));
  }
  for (const counterId of ['', '0', '01', '-1', '1234567890123456', '123;alert(1)', 123]) {
    assert.throws(() => parseMetrikaConfig({ ...draft, enabled: true, counterId }));
  }
  const enabled = { ...draft, enabled: true, counterId: '123456789012345' };
  assert.deepEqual(parseMetrikaConfig(enabled), enabled);
  assert.throws(() => parseMetrikaConfig({ ...draft, extra: true }));
  assert.throws(() => parseMetrikaConfig({ ...draft, events: { ...draft.events, lead_created: 'yes' } }));
  assert.throws(() => parseMetrikaConfig({ ...draft, events: { ...draft.events, phone_click: true } }));
  assert.throws(() => parseMetrikaConfig({ ...draft, events: {} }));
});

test('static catalog renders published Metrika settings with stable legacy and disabled states', () => {
  const service = new SiteCatalogService({});
  const source = officialSiteSource();
  assert.equal(Object.hasOwn(service.renderSource(source), 'metrika'), false);
  const metrika = { ...defaultMetrikaConfig(), enabled: false, counterId: '12345' };
  assert.deepEqual(service.renderSource({ ...source, metrika }).metrika, metrika);
  assert.throws(() => service.renderSource({ ...source, metrika: { enabled: true } }));
});

test('history and restoration reject revisions outside the PostgreSQL integer range', async () => {
  const service = new MetrikaSettingsService({ site: { findUnique: async () => ({ id: 's' }) } }, {}, {});
  const outOfRange = 2 ** 31;
  await assert.rejects(service.history('s', outOfRange), error => error.getStatus() === 400);
  assert.throws(() => service.restore('s', 0, outOfRange), error => error.getStatus() === 400);
});
