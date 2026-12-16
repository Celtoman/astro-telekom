const test = require('node:test');
const assert = require('node:assert/strict');
const { intakeCases, tariff } = require('./helpers/lead-intake-cases.cjs');
const { AddressChecksController } = require('../apps/api/dist/address-checks.controller.js');
const { PublicLeadsController } = require('../apps/api/dist/public-leads.controller.js');
const { createGlobalValidationPipe } = require('../apps/api/dist/security-options.js');
const { CreateLeadDto } = require('../apps/api/dist/public.dto.js');
const session = '00000000-0000-4000-8000-000000000022';
const cities = [
  { id: 'city-1', slug: 'kazan', name: 'Казань', region: { name: 'Татарстан' }, tariffs: [tariff] },
  { id: 'city-2', slug: 'sankt-peterburg', name: 'Санкт-Петербург', region: { name: 'Санкт-Петербург' }, tariffs: [tariff] },
];
const globalPages = [
  { id: 'r', slug: 'wifi-router', type: 'EQUIPMENT_ROUTER', content: { version: '1.0.0' } },
  { id: 'm', slug: 'movix', type: 'EQUIPMENT_TV_BOX', content: { version: '1.0.0' } },
];

async function fixture(item) {
  const saved = [], events = [];
  let check;
  const site = { id: 'site-1', status: 'PUBLISHED', slug: 'domru-site' };
  const db = {
    site: { findFirst: async () => site, findUnique: async () => site },
    city: { findMany: async () => cities, findFirst: async ({ where }) => cities.find(c => c.slug === where.slug) },
    page: { findFirst: async ({ where }) => globalPages.find(p => p.slug === where.slug && p.type === where.type) },
    tariff: { findFirst: async () => tariff },
    sitePublication: { findFirst: async () => ({ catalog: { cities, globalPages, routes: globalPages.map(p => ({ path: '/' + p.slug })) } }) },
    addressCheck: {
      create: async ({ data }) => check = { ...data, id: item.check.id },
      findFirst: async ({ where }) => where.id === check.id && where.siteId === site.id && where.cityId === check.cityId ? check : null,
    },
    lead: {
      findMany: async () => [],
      findUnique: async ({ where }) => saved.find(row => row.submissionKey === where.submissionKey) ?? null,
      create: async ({ data }) => {
        const row = { ...data, id: 'receipt', status: 'NEW', site, city: cities[0] };
        saved.push(row);
        return row;
      },
    },
    leadDecisionEvent: { create: async ({ data }) => { events.push(data); return data; } },
    $transaction: async fn => fn(db),
    $queryRaw: async () => [], $executeRaw: async () => 0,
  };
  const checks = new AddressChecksController(
    { check: async () => ({ status: 'AVAILABLE', providerResponse: item.check.response }) },
    db, { clean: async () => item.check.response.suggestion });
  const result = await checks.check({ address: item.check.address, suggestion: item.check.response.suggestion,
    citySlug: 'kazan', objectType: item.check.objectType, addressSession: session });
  const input = { ...item.input, addressSession: session, addressProof: result.addressProof };
  const controller = new PublicLeadsController(db, { enqueueTracked: assert.fail }, { create: assert.fail, enqueueTracked: assert.fail });
  const pipe = createGlobalValidationPipe();
  const submit = async body => controller.create(await pipe.transform(body, { type: 'body', metatype: CreateLeadDto }), {});
  return { input, submit, saved, check, events };
}

test.beforeEach(t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, TARIFNIK_TARGET_PROVIDER_ID: '8', LEAD_INTAKE_V2: 'true' };
});

for (const item of intakeCases()) {
  test('A04: ' + item.type + ' stores verified context once and holds delivery', async () => {
    const { input, submit, saved, check, events } = await fixture(item);
    const result = await submit(input);
    assert.equal(result.id, 'receipt');
    const [row] = saved;
    const expected = item.expected.record;
    assert.equal(row.intakeType, item.type);
    assert.equal(row.intakeCategory, expected.category);
    assert.equal(row.phone, expected.phone);
    assert.equal(row.address, expected.address);
    assert.equal(row.cityId, expected.cityId);
    assert.equal(row.pageUrl, expected.pageUrl);
    assert.equal(row.placement, expected.placement);
    assert.equal(row.processingStatus, 'DECISION_PENDING');
    assert.equal(row.groupOutcome, 'pending');
    assert.equal(row.groupVersion, 1);
    assert.equal(row.activeVariantKey, row.variantKey);
    assert.match(row.variantKey, /^[0-9a-f]{64}$/);
    assert.equal(events.length, 1);
    assert.equal(JSON.stringify([row, events]).includes(input.addressProof), false);
    if (item.type === 'callback_tariff') {
      assert.equal(row.tariffId ?? null, null);
      assert.equal(row.interestSnapshot.offerCity, 'Санкт-Петербург');
    }
    if (item.type === 'connect_tariff') assert.equal(row.configurationSnapshot.tariff.id, tariff.id);
    if (expected.subject.modelName) assert.equal(row.interestSnapshot.modelName, expected.subject.modelName);
    check.completedAt = new Date(0);
    assert.equal((await submit(input)).id, result.id);
    await assert.rejects(submit({ ...input, comment: 'Другой вопрос' }), /Ключ отправки/);
    assert.equal(saved.length, 1);
    assert.equal(events.length, 1);
  });
}

test('A04: invalid or stale submissions leave no lead, decision or notification', async () => {
  const { input, submit, check, saved, events } = await fixture(intakeCases()[5]);
  for (const patch of [
    { addressSession: undefined, addressProof: undefined, addressCheckId: undefined, placement: undefined, routerModelKey: undefined },
    { routerModelKey: 'invented' }, { movixModelKey: 'movix' }, { addressProof: '0'.repeat(64) },
    { addressCheckId: 'other' }, { configuration: intakeCases()[0].input.configuration },
    { consentAccepted: false }, { phone: '123' }, { website: 'bot' }, { citySlug: 'sankt-peterburg' },
    { address: 'подмена адреса' }, { interestTariffSlug: 'giga-1000' }, { objectType: 'house' },
    { pageSlug: 'movix', pageScope: 'GLOBAL' }, { name: 'Клиент' },
  ]) await assert.rejects(submit({ ...input, ...patch }), error => error.getStatus() === 400);
  check.completedAt = new Date(0);
  await assert.rejects(submit(input), error => error.getResponse().code === 'ADDRESS_RECHECK_REQUIRED');
  assert.deepEqual([saved, events], [[], []]);
});
