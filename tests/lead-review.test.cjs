const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { LeadReviewService, reviewVersion } = require('../apps/api/dist/lead-review.service.js');
const { LeadReviewDto } = require('../apps/api/dist/lead-review.dto.js');
const { createGlobalValidationPipe } = require('../apps/api/dist/security-options.js');

test('D04: commands bind every version, cannot inject caller data or skip confirmation', async () => {
  const base = { id: 'id', updatedAt: new Date(), groupVersion: 1, deliveryNextAttempt: 1 };
  const initial = reviewVersion(base, base, 1);
  assert.notEqual(initial, reviewVersion(base, base, 2));
  assert.notEqual(initial, reviewVersion(base, { ...base, updatedAt: new Date(1) }, 1));
  assert.notEqual(initial, reviewVersion({ ...base, deliveryNextAttempt: 2 }, base, 1));
  const command = { key: randomUUID(), confirmed: true, version: initial, command: 'approve' };
  const pipe = createGlobalValidationPipe();
  const validate = (b) => pipe.transform(b, { type: 'body', metatype: LeadReviewDto });
  await validate(command);
  for (const extra of [
    { actorId: 'fake' },
    { channel: 'ADMIN' },
    { confirmed: false },
    { key: '1' },
    { command: 'force_send' },
    { comment: 'other' },
  ]) {
    await assert.rejects(validate({ ...command, ...extra }));
  }
  await assert.rejects(new LeadReviewService({}).execute('id', command, {}), (e) => e.getStatus() === 403);
});

test('D06: manual replay is throttled and reconciliation checks ID and time', () => {
  const { manualReceipt, canRetry } = require('../apps/api/dist/lead-reconciliation.service.js');
  const now = new Date('2026-12-16T18:00:00Z');
  assert.equal(canRetry(null, now), true);
  assert.equal(canRetry(new Date(+now - 1799999), now), false);
  assert.equal(canRetry(new Date(+now - 1800000), now), true);
  assert.deepEqual(manualReceipt({}, now), {
    externalLeadId: null, externalStatus: 'operator_verified', partnerAcceptedAt: null, deliveryConfirmedAt: now,
  });
  const externalId = randomUUID();
  assert.equal(manualReceipt({ externalId }, now).partnerAcceptedAt, null);
  assert.throws(() => manualReceipt({ externalId: 'unknown' }, now));
  assert.throws(() => manualReceipt({ externalId, acceptedAt: new Date(+now + 1).toISOString() }, now));
  assert.equal(
    +manualReceipt({ externalId, acceptedAt: '2026-12-16T10:00:00Z' }, now).partnerAcceptedAt,
    +now - 8 * 3600000,
  );
});

const { journalDelivery } = require('../apps/api/dist/crm-leads.controller.js');
const { authorizeReplay } = require('../apps/api/dist/lead-reconciliation.service.js');

test('D08: acceptance requires matching evidence, queue and missing evidence differ', () => {
  const base = {
    updatedAt: new Date(),
    processingStatus: 'DELIVERED',
    externalStatus: 'created_duplicate',
    externalLeadId: 'TEST-1',
    deliveryAttempts: [],
    deliveryNextAttempt: null,
  };
  assert.equal(journalDelivery(base), 'accepted');
  assert.equal(journalDelivery({ ...base, externalStatus: null }), 'unknown');
  assert.equal(journalDelivery({ ...base, externalLeadId: null }), 'unknown');
  assert.equal(journalDelivery({ ...base, processingStatus: 'PENDING', deliveryNextAttempt: 1 }), 'queued');
  assert.equal(journalDelivery({ ...base, processingStatus: 'DUPLICATE_SUPPRESSED' }), 'not_sent');
});
test('D06: manual replay retains the original scope of a verified exception', () => {
  const evidence = { outcome: 'approve_exception', createdAt: new Date() };
  assert.deepEqual(authorizeReplay(evidence), {
    reviewResolution: 'approve_exception',
    reviewResolvedAt: evidence.createdAt,
  });
  assert.deepEqual(authorizeReplay({ outcome: 'finish' }), {});
  assert.deepEqual(authorizeReplay(null), {});
});

test('manual transfer always has a full confirmation window and separate clocks', () => {
  const { freshness, canReopen } = require('../apps/api/dist/lead-review-policy.js');
  const now=new Date('2026-12-17T10:00:00Z');
  const ago=minutes=>new Date(+now-minutes*60000);
  assert.deepEqual(freshness(ago(44),ago(45),ago(1425),now),[]);
  assert.deepEqual(freshness(ago(46),null,ago(1426),now),['house','contract','phone']);
  assert.deepEqual(freshness(ago(1),ago(46),ago(1),now),['contract']);
  const duplicate={groupOutcome:'duplicate',variantKey:'v',createdAt:ago(10079)};
  assert.equal(canReopen(duplicate,now,false,false),true);
  assert.equal(canReopen(duplicate,now,true,false),false);
  assert.equal(canReopen(duplicate,now,false,true),false);
  assert.equal(canReopen({...duplicate,createdAt:ago(10080)},now,false,false),false);
});
