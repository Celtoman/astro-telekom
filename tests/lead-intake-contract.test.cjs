const test = require('node:test');
const assert = require('node:assert/strict');
const { intakeCases } = require('./helpers/lead-intake-cases.cjs');
const { buildLeadAttribution } = require('../apps/api/dist/lead-attribution.js');
const { readTarifnikCoverageSnapshot } = require('../apps/api/dist/coverage.service.js');
const { submitAppeal } = require('../apps/api/dist/tarifnik-appeal-result.js');
const { buildAppealPayload } = require('../apps/api/dist/tarifnik-appeal-payload.js');
const { trackGoal } = require('../apps/web/src/lib/metrika-events.mjs');

function draft(item) {
  const { check, expected, input } = item;
  return {
    campaign: 'test', phone: input.phone, objectType: check.objectType,
    coverage: readTarifnikCoverageSnapshot(check.response), targetProviderId: '8',
    subject: expected.record.subject, question: input.comment,
  };
}

for (const item of intakeCases()) {
  test('A01: ' + item.type + ' sends the exact verified address and subject to a fake transport', async t => {
    const { input, expected, check } = item;
    const attribution = buildLeadAttribution(input, {}, new Date(item.now));
    assert.equal(attribution.snapshot.firstTouch.utm.utm_campaign, 'ad-first');
    assert.equal(attribution.snapshot.lastTouch.utm.utm_campaign, 'ad-last');
    assert.equal(attribution.snapshot.formName, expected.record.formName);
    assert.equal(attribution.legacy.pageUrl, expected.record.pageUrl);
    assert.equal(attribution.snapshot.timeOnSiteSeconds, 120);
    assert.equal(input.addressCheckId, check.id);
    const result = buildAppealPayload(draft(item));
    assert.equal(result.ok, true);
    const appealId = '00000000-0000-4000-8000-000000000088';
    const transport = t.mock.method(globalThis, 'fetch', async () => Response.json({ result: 'created', appeal_id: appealId }));
    const receipt = await submitAppeal('https://partner.invalid/appeal/create', 'fixture', result.payload);
    assert.equal(transport.mock.callCount(), 1);
    const [url, options] = transport.mock.calls[0].arguments;
    assert.equal(url, 'https://partner.invalid/appeal/create');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), expected.appeal);
    assert.equal(receipt.kind, 'accepted');
    assert.equal(receipt.id, appealId);
  });
}

test('A01: invalid parameters and unverified coverage produce no payload across all seven types', () => {
  for (const item of intakeCases()) {
    const input = draft(item);
    for (const [field, value] of [
      ['phone', '123'], ['objectType', 'b2b'], ['campaign', ' '], ['campaign', 'x'.repeat(256)],
      ['coverage', null], ['targetProviderId', '9'], ['question', 'я'.repeat(501)],
      ['coverage', { ...input.coverage, hasTargetProvider: false }],
      ['coverage', { ...input.coverage, suggestion: { ...input.coverage.suggestion, data: {} } }],
      ['subject', { type: 'router', modelName: '' }], ['subject', { type: 'unknown' }],
    ]) {
      const result = buildAppealPayload({ ...input, [field]: value });
      assert.equal(result.ok, false, item.type + ': ' + field);
      assert.equal(Object.hasOwn(result, 'payload'), false);
    }
  }
});

test('A01: 300 characters include the separator, 500 belong to the unmodified question', () => {
  const input = draft(intakeCases().find(item => item.type === 'movix'));
  const modelName = 'М'.repeat(300 - 'Заказ ТВ-приставки .\n'.length);
  const question = 'я'.repeat(498) + '\n🙂';
  const subject = { ...input.subject, modelName };
  const result = buildAppealPayload({ ...input, subject, question });
  assert.equal(result.ok, true);
  assert.equal(Array.from(result.payload.comment).length, 800);
  assert.equal(result.payload.comment.endsWith('\n' + question), true);
  assert.equal(buildAppealPayload({ ...input, subject: { ...subject, modelName: modelName + 'я' }, question }).ok, false);
  assert.equal(buildAppealPayload({ ...input, question: question + '!' }).ok, false);
});

test('A01: one city needs no cross-city disclaimer, a different city needs both names', () => {
  const input = draft(intakeCases().find(item => item.type === 'callback_tariff'));
  const same = buildAppealPayload({ ...input, subject: { ...input.subject, otherCity: false, offerCity: 'Казань' } });
  assert.equal(same.payload.comment, 'Консультация по тарифу «Гига+ 1000».\nКакая скорость доступна?');
  assert.equal(buildAppealPayload({ ...input, subject: { ...input.subject, offerCity: '' } }).ok, false);
});

test('A01: each confirmed ID contributes one conversion and no contacts or private data', t => {
  const previous = globalThis.window;
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const goals = [];
  globalThis.window = {
    __siteMetrika: { events: ['lead_created'], counterId: 15001, pageType: 'CITY_HOME', path: '/kazan' },
    ym: (...args) => goals.push(args),
  };
  for (const { input, expected } of intakeCases()) {
    const params = { ...expected.event, phone: input.phone, address: expected.record.address, comment: input.comment };
    const before = goals.length;
    trackGoal('lead_created', params, '');
    assert.equal(goals.length, before);
    trackGoal('lead_created', params, input.submissionKey);
    trackGoal('lead_created', params, input.submissionKey);
    assert.equal(goals.length, before + 1);
    assert.deepEqual(goals.at(-1), [15001, 'reachGoal', 'lead_created', {
      page_type: 'CITY_HOME', path: '/kazan', ...expected.event,
    }]);
  }
});
