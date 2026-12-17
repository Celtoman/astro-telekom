const test = require('node:test');
const assert = require('node:assert/strict');
const { AddressChecksController } = require('../apps/api/dist/address-checks.controller.js');
const { intakeCases } = require('./helpers/lead-intake-cases.cjs');
const session = '00000000-0000-4000-8000-000000000022';

function scenario() {
  const { check } = intakeCases()[0];
  const cities = [
    { id: 'from', slug: 'sankt-peterburg', name: 'Санкт-Петербург', region: { name: 'Санкт-Петербург' } },
    { id: 'actual', slug: 'kazan', name: 'Казань', region: { name: 'Республика Татарстан' } },
  ];
  const calls = [], saved = [];
  const controller = new AddressChecksController({
    check: async value => {
      calls.push(value);
      return { status: 'AVAILABLE', available: true, alternatives: [], providerResponse: check.response };
    },
  }, {
    site: { findUnique: async () => ({ status: 'PUBLISHED', id: 'site' }) },
    city: { findFirst: async () => cities[0], findMany: async () => cities },
    addressCheck: { create: async ({ data }) => { saved.push(data); return { id: 'verified' }; } },
  }, { clean: async () => check.response.suggestion });
  const body = { citySlug: cities[0].slug, address: check.address, suggestion: check.response.suggestion, addressSession: session };
  return { calls, saved, cities, body, controller };
}

test('A03: the house decides the city while the origin remains separate and the token stays private', async () => {
  const { controller, calls, saved, body } = scenario();
  const result = await controller.check(body);
  assert.equal(result.citySlug, 'kazan');
  assert.equal(calls[0].citySlug, 'kazan');
  assert.equal(saved[0].cityId, 'actual');
  assert.equal(saved[0].sourceContext.citySlug, 'sankt-peterburg');
  assert.equal(saved[0].checkKind, 'USER');
  assert.match(result.addressProof, /^[a-f0-9]{64}$/);
  assert.equal(result.checkedAt, saved[0].completedAt.toISOString());
  assert.equal(Date.parse(result.expiresAt) - saved[0].completedAt.getTime(), 3600000);
  assert.ok(!JSON.stringify(saved).includes(session));
  assert.ok(!JSON.stringify(saved).includes(result.addressProof));
});

test('A03: unresolved city and missing house are stopped before provider lookup', async () => {
  for (const fail of ['city', 'house', 'flat']) {
    const { controller, calls, saved, cities, body } = scenario();
    if (fail === 'city') cities.pop();
    else if (fail === 'house') body.suggestion.data.house = '';
    else body.suggestion.data.flat = '12';
    await assert.rejects(controller.check(body), error => error.getStatus() >= 400);
    assert.deepEqual([calls.length, saved.length], [0, 0]);
  }
});

test('A03: reuse requires the same site, home, session, provider and a fresh result', async () => {
  const { controller, saved, body } = scenario();
  const result = await controller.check(body);
  const { acceptsAddressProof } = require('../apps/api/dist/lead-address-policy.js');
  const check = { id: 'verified', ...saved[0] };
  const input = {
    siteId: 'site', cityId: 'actual', addressCheckId: check.id, addressSession: session,
    addressProof: result.addressProof, targetProviderId: '8',
  };
  const start = check.completedAt.getTime();
  assert.equal(acceptsAddressProof(check, input, start), true);
  assert.equal(acceptsAddressProof(check, input, start + 3599999), true);
  for (const offset of [-1, 3600000, 3600001]) assert.equal(acceptsAddressProof(check, input, start + offset), false);
  for (const field of Object.keys(input)) {
    assert.equal(acceptsAddressProof(check, { ...input, [field]: 'other' }, start), false, field);
  }
  for (const change of [{ status: 'UNAVAILABLE' }, { completedAt: null }, { response: null }, { checkKind: 'OPERATOR' },
    { houseKey: null }, { objectType: 'house' }, { address: 'another' }]) {
    assert.equal(acceptsAddressProof({ ...check, ...change }, input, start), false);
  }
  check.response.suggestion.data.block = '3';
  assert.equal(acceptsAddressProof(check, input, start), false);
});
