const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { buildLeadAttribution } = require('../apps/api/dist/lead-attribution.js');
const { intakeCases } = require('./helpers/lead-intake-cases.cjs');

test('A02: missing first-touch campaign is never filled with the final ad or legacy query', () => {
  const { input, now } = intakeCases()[2];
  input.utm = { utm_campaign: 'ad-last' };
  input.referrer = 'https://last.test/';
  input.session.firstTouch = { url: 'https://site.test/' };
  const { snapshot, legacy } = buildLeadAttribution(input, {}, new Date(now));
  assert.deepEqual(snapshot.firstTouch.utm, {});
  assert.equal(snapshot.firstTouch.referrer, null);
  assert.equal(snapshot.lastTouch.utm.utm_campaign, 'ad-last');
  assert.equal(legacy.utm.utm_campaign, 'ad-last');
});

test('A02: an API fallback retains the known submission and marks first acquisition unknown', () => {
  const { snapshot, legacy } = buildLeadAttribution({
    pageUrl: 'https://site.test/wifi-router?phone=private', utm: { utm_campaign: 'ad-last' },
  }, {});
  assert.equal(snapshot.capture, 'api_fallback');
  assert.deepEqual(snapshot.firstTouch.utm, {});
  assert.equal(snapshot.firstTouch.url, 'https://site.test/wifi-router');
  assert.equal(legacy.utm.utm_campaign, 'ad-last');
});

test('A02: nullable context columns preserve the history without scheduling delivery', () => {
  const sql = readFileSync(resolve(__dirname, '../prisma/migrations/0094_lead_intake_context/migration.sql'), 'utf8');
  assert.doesNotMatch(sql, /\b(?:UPDATE|INSERT|DELETE|DROP|TRUNCATE|DEFAULT)\b|\bNOT NULL\b/i);
  const { Prisma } = require('../apps/api/generated');
  const schema = readFileSync(resolve(__dirname, '../prisma/schema.prisma'), 'utf8');
  for (const [model, fields] of Object.entries({
    AddressCheck: ['completedAt', 'checkKind', 'sessionHash', 'houseKey', 'reuseHash', 'sourceContext'],
    Lead: ['intakeType', 'intakeCategory', 'intakeVersion', 'placement', 'interestSnapshot', 'launchWindow'],
    LeadDecisionEvent: ['ruleVersion', 'reasonCode', 'fromStatus', 'toStatus', 'decisionSource'],
  })) {
    const definition = Prisma.dmmf.datamodel.models.find(item => item.name === model);
    const block = schema.split('model ' + model + ' {')[1].split('}')[0];
    for (const name of fields) {
      assert.ok(definition.fields.some(item => item.name === name), model + '.' + name);
      assert.match(block, new RegExp('^\\s*' + name + '\\s+\\w+\\?', 'm'));
      assert.ok(sql.includes('"' + name + '"'));
    }
  }
});
