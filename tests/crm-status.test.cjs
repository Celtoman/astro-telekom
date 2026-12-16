const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CrmLeadsController } = require('../apps/api/dist/crm-leads.controller.js');

function setup(count = 1) {
  const history = [];
  const current = { id: 'lead', status: 'NEW', updatedAt: new Date('2026-01-01') };
  const tx = {
    lead: {
      findUnique: async () => current,
      updateMany: async ({ where }) => {
        assert.equal(where.status, 'NEW');
        assert.equal(where.updatedAt, current.updatedAt);
        return { count };
      },
      findUniqueOrThrow: async () => ({ ...current, status: 'IN_PROGRESS' }),
    },
    leadStatusHistory: { create: async ({ data }) => history.push(data) },
  };
  return { history, controller: new CrmLeadsController({ $transaction: async callback => callback(tx) }) };
}
test('status history records authenticated operator', async () => {
  const f = setup();
  await f.controller.updateStatus('lead', { status: 'IN_PROGRESS', comment: ' Звонок ' }, { user: { id: 'operator' } });
  assert.deepEqual(f.history[0], { leadId: 'lead', fromStatus: 'NEW', toStatus: 'IN_PROGRESS', comment: 'Звонок', actorId: 'operator' });
});
test('concurrent change returns conflict without inaccurate history', async () => {
  const f = setup(0);
  await assert.rejects(f.controller.updateStatus('lead', { status: 'IN_PROGRESS' }, {}), error => error.getStatus() === 409);
  assert.equal(f.history.length, 0);
});
test('same status does not produce duplicate transition', async () => {
  const f = setup();
  await f.controller.updateStatus('lead', { status: 'NEW' }, {});
  assert.equal(f.history.length, 0);
});
test('unsupported status is rejected', async () => {
  const f = setup();
  await assert.rejects(f.controller.updateStatus('lead', { status: 'BOGUS' }, {}), error => error.getStatus() === 400);
});

const oldVersion = new Date('2026-01-01');
const versionBody = { expectedUpdatedAt: oldVersion.toISOString() };
const operator = { user: { id: 'operator' } };
function attempt(channel, attemptNumber, overrides = {}) {
  return { channel, attemptNumber, status: 'OUTCOME_UNKNOWN', error: null, createdAt: oldVersion, ...overrides };
}
function reconciliation(overrides = {}, claimCount = 1) {
  const lead = { id: 'lead', phone: '79000000000', processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN',
    updatedAt: oldVersion, deliveryNextAttempt: null, deliveryAttempts: [attempt('API', 2)], ...overrides };
  const writes = [], events = [], jobs = [];
  let committed = false;
  const controller = new CrmLeadsController({ $transaction: async run => {
    const result = await run({
      lead: { findUnique: async () => ({ ...lead }), updateMany: async arg => {
        assert.equal(arg.where.id, lead.id);
        assert.equal(arg.where.updatedAt, lead.updatedAt);
        assert.equal(arg.where.processingStatus, lead.processingStatus);
        writes.push(arg);
        if (claimCount) Object.assign(lead, arg.data);
        return { count: claimCount };
      } },
      leadDecisionEvent: { create: async ({ data }) => events.push(data) },
    });
    committed = true;
    return result;
  } }, { enqueueTracked: async (...args) => {
    assert.equal(committed, true);
    jobs.push(args);
    return { queued: true, processingStatus: 'PENDING' };
  } });
  const review = (outcome, extra = {}) => controller.reconcileDelivery('lead', { ...versionBody, reason: 'Ответ оператора получателя', outcome, ...extra }, operator);
  const retry = body => controller.retryDelivery('lead', body);
  return { lead, writes, events, jobs, review, retry };
}

test('orphan first submission never claims an external verification; queue-only history is safe', async () => {
  for (const processingStatus of ['PENDING', 'DELIVERY_QUEUE_ERROR']) {
    const f = reconciliation({ processingStatus, deliveryAttempts: [attempt('QUEUE', 8)] });
    await assert.rejects(f.review('ABSENT'), error => error.getStatus() === 400);
    const result = await f.retry(versionBody);
    assert.deepEqual(f.jobs, [['lead', 1, 0, 1]]);
    assert.equal(result.queued, true);
    assert.equal(f.lead.deliveryRetryBasis, null);
    assert.equal(f.lead.deliveryNextAttempt, null);
    assert.equal(f.events.length, 0);
  }
});

test('legacy pending, queue failure, all fallback outcomes and API ambiguity require explicit reconciliation', async () => {
  for (const processingStatus of ['PENDING', 'DELIVERY_QUEUE_ERROR', 'DELIVERY_API_OUTCOME_UNKNOWN', 'DELIVERY_ERROR_EMAIL_SENT',
    'DELIVERY_ERROR_EMAIL_FAILED', 'DELIVERY_EMAIL_OUTCOME_UNKNOWN']) {
    const f = reconciliation({ processingStatus, deliveryAttempts: [attempt('API', 2, {status:'FAILED'}), attempt('EMAIL', 4)] });
    await assert.rejects(f.retry({ ...versionBody, confirmUnknownOutcome: true }), error => error.getStatus() === 400);
    await assert.rejects(f.review('ABSENT', { reason: '   ' }), error => error.getStatus() === 400);
    await f.review('ABSENT');
    assert.equal(f.lead.processingStatus, 'PENDING');
    assert.equal(f.lead.deliveryNextAttempt, 5);
    assert.equal(f.lead.deliveryNextRetryNumber, 1);
    assert.equal(f.lead.deliveryRetryBasis, 'OPERATOR_VERIFIED_ABSENT');
    assert.ok(f.lead.deliveryDueAt instanceof Date);
    assert.deepEqual(f.jobs, [['lead', 5, 0, 1]]);
    assert.equal(f.events[0].actorId, 'operator');
    assert.equal(f.events[0].type, 'DELIVERY_RECONCILIATION');
    assert.equal(f.events[0].outcome, 'ABSENT');
    assert.equal(f.events[0].evidence.reason, 'Ответ оператора получателя');
    assert.equal(f.events[0].evidence.previousStatus, processingStatus);
    assert.equal(f.events[0].evidence.nextApiAttempt, 5);
  }
});

test('unknown outcome with missing legacy history can explicitly authorize first external attempt', async () => {
  const f = reconciliation({ deliveryAttempts: [] });
  await f.review('ABSENT');
  assert.equal(f.lead.deliveryRetryBasis, 'OPERATOR_VERIFIED_ABSENT');
  assert.equal(f.events[0].attemptNumber, null);
  assert.deepEqual(f.jobs, [['lead', 1, 0, 1]]);
});

test('found receipt finalizes delivery and unresolved result pauses a legacy pending lead without another request', async () => {
  const found = reconciliation();
  const manual = reconciliation();
  await manual.review('FOUND');
  assert.equal(manual.lead.processingStatus, 'DELIVERED');
  assert.equal(manual.lead.externalLeadId, null);
  assert.equal(manual.lead.externalStatus, 'operator_verified');
  assert.equal(manual.jobs.length, 0);
  await found.review('FOUND', { externalId: ' external-17 ' });
  assert.equal(found.lead.processingStatus, 'DELIVERED');
  assert.equal(found.lead.externalLeadId, 'external-17');
  assert.equal(found.events[0].evidence.externalId, 'external-17');
  assert.equal(found.events[0].attemptNumber, 2);
  assert.equal(found.events[0].evidence.channel, 'API');
  assert.equal(found.jobs.length, 0);
  const pending = reconciliation({ processingStatus: 'PENDING', deliveryAttempts: [attempt('EMAIL', 1)] });
  await pending.review('UNRESOLVED');
  assert.equal(pending.lead.processingStatus, 'DELIVERY_EMAIL_OUTCOME_UNKNOWN');
  assert.equal(pending.lead.deliveryDueAt, null);
  assert.equal(pending.events[0].outcome, 'UNRESOLVED');
  assert.equal(pending.jobs.length, 0);
});

test('fresh in-flight work, pending authorized retries and unrelated routes cannot be taken over', async () => {
  for (const overrides of [
    { processingStatus: 'DELIVERY_EMAIL_OUTCOME_UNKNOWN', deliveryAttempts: [attempt('EMAIL', 1, { createdAt: new Date() })] },
    { processingStatus: 'PENDING', deliveryNextAttempt: 3 },
    ...['MANUAL_CHECK', 'MANUAL_CHECK_API', 'ADDRESS_CLARIFICATION', 'NON_SALES_NOT_SENT',
      'PROVIDER_NOT_AVAILABLE_NOT_SENT', 'NO_PROVIDERS_NOT_SENT', 'ACTIVE_SUBSCRIBER_NOT_SENT', 'DUPLICATE_SUPPRESSED',
      'DELIVERED', 'DECISION_PENDING', 'DECISION_RUNNING', 'PHONE_CHECK_RETRY', 'PHONE_CHECK_FAILED',
      'PHONE_INVALID_NOT_SENT'].map(processingStatus => ({processingStatus})),
  ]) {
    const f = reconciliation(overrides);
    await assert.rejects(f.retry(versionBody), error => error.getStatus() === 400);
    await assert.rejects(f.review('ABSENT'), error => error.getStatus() === 400);
    assert.equal(f.jobs.length + f.writes.length + f.events.length, 0);
  }
});

test('stale client version, missing version and a lost CAS do not authorize a retry or write audit evidence', async () => {
  const stale = reconciliation();
  await assert.rejects(stale.review('ABSENT', {expectedUpdatedAt:new Date().toISOString()}), error => error.getStatus() === 409);
  await assert.rejects(stale.review('ABSENT', {expectedUpdatedAt:undefined}), error => error.getStatus() === 400);
  const raced = reconciliation({}, 0);
  await assert.rejects(raced.review('ABSENT'), error => error.getStatus() === 409);
  assert.equal(raced.jobs.length + raced.events.length, 0);
  await stale.review('UNRESOLVED');
  await assert.rejects(stale.review('ABSENT'), error => error.getStatus() === 409);
  assert.equal(stale.jobs.length, 0);
});

test('failed phone verification and new or legacy 422 cannot authorize resubmission, including after unresolved review', async () => {
  for (const error of ['TARIFNIK_PHONE_REJECTED_422', 'Tarifnik responded 422']) {
    const f = reconciliation({ processingStatus: 'MANUAL_CHECK', deliveryAttempts: [attempt('API', 1, {status:'FAILED', error})] });
    await assert.rejects(f.review('ABSENT'), error => error.getStatus() === 400);
    await f.review('UNRESOLVED');
    assert.equal(f.lead.processingStatus, 'MANUAL_CHECK');
    await assert.rejects(f.review('ABSENT', {expectedUpdatedAt:f.lead.updatedAt.toISOString()}), error => error.getStatus() === 400);
    assert.equal(f.jobs.length, 0);
  }
  const f = reconciliation({ phoneCheckStatus: 'REJECTED', phoneCheckQc: 1 });
  await assert.rejects(f.review('ABSENT'), error => error.getStatus() === 400);
  assert.equal(f.jobs.length, 0);
});

test('notification retry is delegated to the durable outbox service', async () => {
  let requested;
  const controller = new CrmLeadsController({}, {}, {}, {
    retryForLead: async (leadId) => {
      requested = leadId;
      return { id: 'notification', status: 'QUEUED' };
    },
  });

  const result = await controller.retryNotification('lead');

  assert.equal(requested, 'lead');
  assert.deepEqual(result, { id: 'notification', status: 'QUEUED' });
});

test('manual phone retry requires an exhausted technical check and records operator evidence before queuing', async () => {
  assert.ok(Reflect.getMetadata('__guards__', CrmLeadsController)?.some((guard) => guard.name === 'AdminTokenGuard'));
  const lead = { id: 'lead', phoneCheckStatus: 'FAILED', phoneCheckQc: null, phoneCheckAttempt: 3,
    phoneCheckErrorCode: 'HTTP_503', processingStatus: 'PHONE_CHECK_FAILED', updatedAt: new Date('2026-01-01') };
  const events = [];
  let queued;
  const prisma = {
    $transaction: async (callback) => callback(prisma),
    lead: {
      findUnique: async () => lead,
      updateMany: async ({ where, data }) => {
        assert.equal(where.processingStatus, 'PHONE_CHECK_FAILED');
        Object.assign(lead, data);
        return { count: 1 };
      },
    },
    leadDecisionEvent: { create: async ({ data }) => events.push(data) },
  };
  const controller = new CrmLeadsController(prisma, {}, {}, {}, {
    enqueueTracked: async (...args) => { queued = args; return { queued: true }; },
  });
  const result = await controller.retryPhoneCheck('lead', { user: { id: 'operator-1' } });
  assert.deepEqual(queued, ['lead', 4]);
  assert.equal(result.processingStatus, 'DECISION_PENDING');
  assert.equal(lead.phoneCheckStatus, 'PENDING');
  assert.equal(events[0].type, 'MANUAL_PHONE_RETRY');
  assert.equal(events[0].actorId, 'operator-1');
  assert.equal(events[0].attemptNumber, 4);
  assert.equal(events[0].evidence.previousErrorCode, 'HTTP_503');
});

test('manual phone retry cannot bypass a final qc or an unrelated processing state', async () => {
  for (const override of [
    { phoneCheckStatus: 'REJECTED', phoneCheckQc: 1, processingStatus: 'PHONE_INVALID_NOT_SENT' },
    { phoneCheckStatus: 'FAILED', phoneCheckQc: null, processingStatus: 'MANUAL_CHECK' },
  ]) {
    const prisma = { $transaction: async (callback) => callback(prisma),
      lead: { findUnique: async () => ({ id: 'lead', ...override }) } };
    const controller = new CrmLeadsController(prisma, {}, {}, {}, {
      enqueueTracked: async () => assert.fail('blocked retry queued'),
    });
    await assert.rejects(controller.retryPhoneCheck('lead', { user: { id: 'operator' } }), (error) => error.getStatus() === 400);
  }
});

test('explicit comment reanalysis preserves the original reason and prior evidence in an audit event', async () => {
  const lead = { id: 'lead', comment: 'Списали деньги', reasonCode: 'new_connection', reasonLabel: 'Новое подключение',
    commentAnalysisVersion: null, commentAnalysisOutcome: null, commentAnalysisEvidence: null,
    processingStatus: 'MANUAL_CHECK', updatedAt: new Date('2026-01-01') };
  const events = [];
  const prisma = {
    $transaction: async (callback) => callback(prisma),
    lead: {
      findUnique: async () => lead,
      updateMany: async ({ data }) => { Object.assign(lead, data); return { count: 1 }; },
    },
    leadDecisionEvent: { create: async ({ data }) => events.push(data) },
  };
  const controller = new CrmLeadsController(prisma, {}, {}, {}, {});
  const result = await controller.reanalyzeComment('lead', { user: { id: 'operator-1' } });
  assert.equal(result.version, 2);
  assert.equal(lead.commentAnalysisOutcome, 'MANUAL_REVIEW');
  assert.equal(lead.processingStatus, 'MANUAL_CHECK');
  assert.equal(lead.reasonCode, 'new_connection');
  assert.equal(lead.reasonLabel, 'Новое подключение');
  assert.equal(events[0].type, 'COMMENT_REANALYSIS');
  assert.equal(events[0].actorId, 'operator-1');
  assert.equal(events[0].evidence.before.version, null);
  assert.equal(events[0].evidence.after.version, 2);
  await assert.rejects(controller.reanalyzeComment('lead', { user: { id: 'operator-1' } }), (error) => error.getStatus() === 400);
});
