const test = require('node:test');
const assert = require('node:assert/strict');
const { checkRetry, classifyContract, assessHouse, profileKey } = require('../apps/api/dist/lead-recheck.service.js');
const { intakeCases } = require('./helpers/lead-intake-cases.cjs');

test('D03: independent schedules from completion, no automatic cycle on manual retry', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  for (const [field, minutes] of [
    ['phone', [5, 30]],
    ['contract', [1, 5]],
  ]) {
    const next = checkRetry(field, 1, now);
    assert.equal(+next, +now + minutes[0] * 60000);
    assert.equal(+checkRetry(field, 2, next), +now + (minutes[0] + minutes[1]) * 60000);
    assert.equal(checkRetry(field, 3, next), null);
    assert.equal(checkRetry(field, 1, next, true), null);
  }
});

test('D03: only a complete negative allows automatic progress', () => {
  assert.equal(classifyContract({ status: 'NOT_FOUND', active: false }), 'not_found');
  assert.equal(classifyContract({ status: 'ACTIVE', active: true }), 'active');
  assert.equal(classifyContract({ status: 'REGIONAL_NOT_FOUND', active: null }), 'regional_not_found');
  assert.equal(
    classifyContract({ status: 'NOT_CONFIGURED', active: null, reason: 'PROFILE_MISSING' }),
    'missing_profile',
  );
  for (const status of ['NOT_CONFIGURED', 'NOT_FOUND', 'ERROR', 'ACTIVE']) {
    assert.equal(classifyContract({ status, active: null }), 'failed');
  }
  assert.equal(classifyContract({ status: 'ERROR', active: true }), 'active');
});

test('D03: address recheck must match the original house and target, technical errors never imply no coverage', () => {
  const snapshot = intakeCases()[0].check.response;
  const result = { status: 'AVAILABLE', available: true, providerResponse: snapshot };
  assert.equal(assessHouse(snapshot, result, '8'), 'available');
  assert.equal(assessHouse(snapshot, result, '9'), 'failed');
  assert.equal(assessHouse(snapshot, { status: 'ERROR', available: null }, '8'), 'failed');
  for (const patch of [{ block: '3' }, { building: 'а' }, { house: '' }, { flat: '2' }, { house_fias_id: 'other' }]) {
    const other = structuredClone(result);
    Object.assign(other.providerResponse.suggestion.data, patch);
    assert.equal(assessHouse(snapshot, other, '8'), 'failed');
  }
  const negative = {
    status: 'UNAVAILABLE',
    available: false,
    providerResponse: { ...snapshot, providers: {}, hasTargetProvider: false, hasAnyProvider: false },
  };
  assert.equal(assessHouse(snapshot, negative, '8'), 'unavailable');
  const keys = Array.from({ length: 15 }, (_, i) => profileKey({ ...snapshot.suggestion.data, house: String(i) }));
  assert.equal(new Set(keys).size, 1);
  assert.notEqual(keys[0], profileKey({ ...snapshot.suggestion.data, region_fias_id: 'new' }));
});
