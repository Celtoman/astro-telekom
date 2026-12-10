const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DomruContractService } = require('../apps/api/dist/domru-contract.service.js');
const { LeadDecisionService } = require('../apps/api/dist/lead-decision.service.js');
const { LeadDecisionController } = require('../apps/api/dist/lead-decision.controller.js');
const { CrmLeadsController } = require('../apps/api/dist/crm-leads.controller.js');

function fixture(phoneResult = { kind: 'FINAL', qc: 0, normalizedPhone: '79001234567' }, overrides = {}) {
  const lead = {
    id: 'lead-1', phone: '79001234567', processingStatus: 'DECISION_PENDING', reasonRoute: 'SALES',
    decisionAttemptNumber: null, decisionLeaseUntil: null,
    phoneCheckStatus: 'PENDING', phoneCheckQc: null, phoneCheckAttempt: null, phoneCheckNextAttemptAt: null,
    decisionLeaseUntil: null, decisionAttemptNumber: null, commentAnalysisOutcome: null,
    city: { subscriberProfileKey: 'kazan' },
    addressCheck: { response: { integration: 'tarifnik', suggestion: { value: 'Казань, 1', unrestricted_value: 'Казань, 1', data: { city: 'Казань', house: '1' } }, providers: { 8: 'Дом.ру' }, targetProviderId: '8', hasAnyProvider: true, hasTargetProvider: true } },
    ...overrides,
  };
  const calls = { phone: 0, contract: 0, delivery: 0, queued: [], updates: [], events: [], contractArgs: [] };
  const prisma = {
    $transaction: async (callback) => callback(prisma),
    lead: {
      findUnique: async () => ({ ...lead }),
      findFirst: async () => null,
      findMany: async () => [],
      updateMany: async ({ where, data }) => {
        if (Object.entries(where).some(([field, expected]) => {
          return expected instanceof Date ? lead[field]?.getTime() !== expected.getTime() : lead[field] !== expected;
        })) return { count: 0 };
        Object.assign(lead, data);
        calls.updates.push(data);
        return { count: 1 };
      },
    },
    leadDecisionEvent: { create: async ({ data }) => { calls.events.push(data); return data; } },
  };
  const dadata = { cleanPhone: async () => { calls.phone += 1; return typeof phoneResult === 'function' ? phoneResult(calls.phone) : phoneResult; } };
  const contract = { check: async (...args) => { calls.contract += 1; calls.contractArgs.push(args); return { status: 'NOT_FOUND', active: false }; } };
  const delivery = { enqueueTracked: async () => { calls.delivery += 1; return { queued: true }; } };
  const service = new LeadDecisionService(prisma, dadata, contract, delivery);
  service.enqueue = async (...args) => { calls.queued.push(args); };
  return { lead, calls, prisma, service };
}

test('qc=0 is saved before subscriber check and only then delivery is enqueued', async () => {
  const f = fixture();
  const result = await f.service.process('lead-1', 1);
  assert.equal(result.status, 'PENDING');
  assert.equal(f.calls.phone, 1);
  assert.equal(f.calls.contract, 1);
  assert.equal(f.calls.delivery, 1);
  assert.equal(f.lead.phoneCheckStatus, 'PASSED');
  assert.equal(f.lead.phoneCheckQc, 0);
  assert.equal(f.lead.phoneCheckNormalized, '79001234567');
  assert.equal(f.lead.processingStatus, 'PENDING');
  assert.equal(f.calls.updates.findIndex((item) => item.phoneCheckQc === 0) < f.calls.updates.findIndex((item) => item.contractResult), true);
});

test('subscriber check receives the normalized actual address without a source city profile', async () => {
  const f = fixture(undefined, { city: { name: 'Казань', subscriberProfileKey: 'татарстан|казань' } });
  const address = { city: 'Самара', region: 'Самарская', house: '1' };
  f.lead.addressCheck.response.suggestion.data = address;
  assert.equal((await f.service.process(f.lead.id, 1)).status, 'PENDING');
  assert.deepEqual(f.calls.contractArgs, [[f.lead.phone, address]]);
});

test('every defined nonzero qc is final and never checks subscriber or delivery', async () => {
  for (const qc of [1, 2, 3, 7]) {
    const f = fixture({ kind: 'FINAL', qc, normalizedPhone: null });
    await f.service.process('lead-1', 1);
    assert.equal(f.lead.processingStatus, 'PHONE_INVALID_NOT_SENT');
    assert.equal(f.lead.phoneCheckStatus, 'REJECTED');
    assert.equal(f.lead.phoneCheckQc, qc);
    assert.equal(f.calls.contract, 0);
    assert.equal(f.calls.delivery, 0);
  }
});

test('technical errors retry at +5m and +30m, then stop without external delivery', async () => {
  const f = fixture({ kind: 'TECHNICAL_ERROR', errorCode: 'HTTP_503' });
  await f.service.process('lead-1', 1);
  assert.equal(f.lead.processingStatus, 'PHONE_CHECK_RETRY');
  assert.equal(f.calls.queued[0][1], 2);
  assert.equal(f.calls.queued[0][2], 5 * 60_000);
  f.lead.phoneCheckNextAttemptAt = new Date(0);
  await f.service.process('lead-1', 2);
  assert.equal(f.calls.queued[1][1], 3);
  assert.equal(f.calls.queued[1][2], 30 * 60_000);
  f.lead.phoneCheckNextAttemptAt = new Date(0);
  await f.service.process('lead-1', 3);
  assert.equal(f.lead.processingStatus, 'PHONE_CHECK_FAILED');
  assert.equal(f.lead.phoneCheckQc, null);
  assert.equal(f.calls.queued.length, 2);
  assert.equal(f.calls.contract, 0);
  assert.equal(f.calls.delivery, 0);
});

test('every phone attempt and final routing decision have append-only evidence', async () => {
  const f = fixture((attempt) => attempt < 3
    ? { kind: 'TECHNICAL_ERROR', errorCode: 'HTTP_503' }
    : { kind: 'FINAL', qc: 0, normalizedPhone: '79001234567' });
  for (const attempt of [1, 2, 3]) {
    f.lead.phoneCheckNextAttemptAt = new Date(0);
    await f.service.process('lead-1', attempt);
  }
  assert.deepEqual(f.calls.events.filter(({ type }) => type === 'PHONE_CHECK').map(({ attemptNumber, outcome }) => [attemptNumber, outcome]), [
    [1, 'RETRYING'], [2, 'RETRYING'], [3, 'PASSED'],
  ]);
  assert.equal(f.calls.events.at(-1).type, 'ROUTE_DECISION');
  assert.equal(f.calls.events.at(-1).outcome, 'PENDING');
  assert.equal(f.calls.events[0].evidence.errorCode, 'HTTP_503');
  assert.equal(f.calls.events[2].evidence.qc, 0);
});

test('reconciler resumes a manually requested phone check at the next global attempt', async () => {
  const f = fixture();
  f.prisma.lead.findMany = async () => [
    { id: 'manual', processingStatus: 'DECISION_PENDING', phoneCheckAttempt: 3 },
  ];
  assert.deepEqual(await f.service.reconcilePending(), { scanned: 1, queued: 1, created: 1, reactivated: 0, existing: 0, errors: 0 });
  assert.deepEqual(f.calls.queued, [['manual', 4, 0]]);
});

test('one CRM click authorizes exactly one phone check through the worker controller after exhaustion', async () => {
  const f = fixture(call => call === 1 ? { kind: 'TECHNICAL_ERROR', errorCode: 'TRANSPORT' }
    : { kind: 'FINAL', qc: 0, normalizedPhone: '79001234567' },
    { processingStatus: 'PHONE_CHECK_FAILED', phoneCheckStatus: 'FAILED', phoneCheckAttempt: 3 });
  const crm = new CrmLeadsController(f.prisma, null, null, null, f.service);
  const worker = new LeadDecisionController(f.service);
  const click = () => crm.retryPhoneCheck(f.lead.id, { user: { id: 'operator' } });
  const clicks = await Promise.allSettled([click(), click()]);
  assert.equal(clicks.filter(result => result.status === 'fulfilled').length, 1);
  assert.deepEqual(f.calls.queued, [[f.lead.id, 4, 0]]);
  assert.equal((await worker.process(f.lead.id, { attemptNumber: 3 })).reason, 'stale_attempt');
  assert.equal((await worker.process(f.lead.id, { attemptNumber: 4 })).status, 'PHONE_CHECK_FAILED');
  assert.equal(f.calls.phone, 1);
  assert.equal(f.lead.phoneCheckNextAttemptAt, null);
  assert.equal(f.calls.queued.length, 1);

  assert.equal((await click()).attemptNumber, 5);
  assert.equal((await worker.process(f.lead.id, { attemptNumber: 4 })).reason, 'stale_attempt');
  assert.equal((await worker.process(f.lead.id, { attemptNumber: 5 })).status, 'PENDING');
  assert.equal((await worker.process(f.lead.id, { attemptNumber: 5 })).skipped, true);
  assert.equal(f.calls.phone, 2);
  assert.equal(f.calls.contract, 1);
  assert.equal(f.calls.delivery, 1);
  assert.deepEqual(f.calls.events.filter(event => event.type === 'MANUAL_PHONE_RETRY').map(event => event.attemptNumber), [4, 5]);
});

test('only an omitted worker attempt defaults to the first phone check', async () => {
  const calls = [];
  const worker = new LeadDecisionController({ process: (id, attempt) => calls.push(attempt) });
  worker.process('lead', {});
  for (const invalid of [null, 0, -1, 1.5, 'invalid', true, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(async () => worker.process('lead', { attemptNumber: invalid }), error => error.getStatus() === 400);
  }
  assert.deepEqual(calls, [1]);
});

test('non-sales and manual reasons short-circuit before DaData Phone', async () => {
  for (const reasonRoute of ['NON_SALES', 'MANUAL']) {
    const f = fixture(undefined, { reasonRoute });
    await f.service.process('lead-1', 1);
    assert.equal(f.calls.phone, 0);
    assert.equal(f.calls.contract, 0);
    assert.equal(f.calls.delivery, 0);
  }
});

test('a final phone result from the prior 24 hours is reused without an API call', async () => {
  const f = fixture();
  f.prisma.lead.findFirst = async ({ where }) => {
    assert.equal(where.phone, '79001234567');
    assert.ok(where.phoneCheckCheckedAt.gte instanceof Date);
    return { phoneCheckQc: 0, phoneCheckNormalized: '79001234567', phoneCheckCheckedAt: new Date() };
  };
  await f.service.process('lead-1', 1);
  assert.equal(f.calls.phone, 0);
  assert.equal(f.lead.phoneCheckSource, 'CACHE');
  assert.equal(f.calls.delivery, 1);
});

test('a technical phone error is never reused as a cached final answer', async () => {
  const f = fixture({ kind: 'TECHNICAL_ERROR', errorCode: 'TRANSPORT' });
  f.prisma.lead.findFirst = async ({ where }) => {
    assert.deepEqual(where.phoneCheckStatus.in, ['PASSED', 'REJECTED']);
    return null;
  };
  await f.service.process('lead-1', 1);
  assert.equal(f.calls.phone, 1);
  assert.equal(f.lead.phoneCheckQc, null);
  assert.equal(f.lead.phoneCheckStatus, 'RETRYING');
  assert.equal(f.calls.contract, 0);
});

test('subscriber and provider failures stop delivery after a passed phone check', async () => {
  for (const response of [{ status: 'ACTIVE', active: true }, { status: 'ERROR', active: null }]) {
    const f = fixture();
    f.service.contract.check = async () => { f.calls.contract += 1; return response; };
    await f.service.process('lead-1', 1);
    assert.equal(f.lead.phoneCheckStatus, 'PASSED');
    assert.equal(f.lead.processingStatus, response.status === 'ACTIVE' ? 'ACTIVE_SUBSCRIBER_NOT_SENT' : 'MANUAL_CHECK_API');
    assert.equal(f.calls.delivery, 0);
  }
});

test('a negative regional lookup uses the actual address and saves a manual decision without delivery', async () => {
  const originalFetch = global.fetch;
  const previousEndpoint = process.env.DOMRU_CONTRACT_API_URL;
  process.env.DOMRU_CONTRACT_API_URL = 'https://example.invalid/contract';
  try {
    let requests = 0;
    global.fetch = async (_, { headers }) => {
      requests++;
      assert.equal(headers.providerid, '5');
      return Response.json({ contacts: [] });
    };
    const f = fixture(undefined, { city: { id: 'samara', subscriberProfileKey: 'самарская|самара' } });
    f.lead.addressCheck.response.suggestion.data = {
      region: 'Татарстан', city: 'Набережные Челны', settlement: 'Неизвестный посёлок',
    };
    f.service.contract = new DomruContractService();
    assert.equal((await f.service.process(f.lead.id, 1)).status, 'MANUAL_CHECK_API');
    assert.equal(requests, 1);
    assert.equal(f.lead.contractResult.status, 'REGIONAL_NOT_FOUND');
    assert.equal(f.lead.contractResult.active, null);
    assert.match(f.lead.contractResult.message, /Казань/u);
    assert.equal(f.calls.delivery, 0);
    assert.equal(f.calls.events.find(event => event.type === 'SUBSCRIBER_CHECK').outcome, 'REGIONAL_NOT_FOUND');
  } finally {
    global.fetch = originalFetch;
    if (previousEndpoint === undefined) delete process.env.DOMRU_CONTRACT_API_URL;
    else process.env.DOMRU_CONTRACT_API_URL = previousEndpoint;
  }
});

test('a duplicate worker job cannot repeat an already decided lead', async () => {
  const f = fixture();
  await f.service.process('lead-1', 1);
  await f.service.process('lead-1', 1);
  assert.equal(f.calls.phone, 1);
  assert.equal(f.calls.contract, 1);
  assert.equal(f.calls.delivery, 1);
});

test('a lease claim lost to another worker does not call any external service', async () => {
  const f = fixture();
  f.prisma.lead.updateMany = async () => ({ count: 0 });
  assert.deepEqual(await f.service.process('lead-1', 1), { skipped: true, reason: 'already_claimed' });
  assert.equal(f.calls.phone, 0);
  assert.equal(f.calls.contract, 0);
});

test('qc=0 with a different normalized number is not an automatic pass', async () => {
  const f = fixture({ kind: 'FINAL', qc: 0, normalizedPhone: '79007654321' });
  await f.service.process('lead-1', 1);
  assert.equal(f.lead.processingStatus, 'PHONE_INVALID_NOT_SENT');
  assert.equal(f.lead.phoneCheckErrorCode, 'NORMALIZED_MISMATCH');
  assert.equal(f.calls.contract, 0);
  assert.equal(f.calls.delivery, 0);
});

test('reconciler re-enqueues saved pending and due retry states after restart', async () => {
  const f = fixture();
  f.prisma.lead.findMany = async ({ where, take }) => {
    assert.equal(take, 100);
    assert.ok(where.OR.some((item) => item.processingStatus === 'DECISION_PENDING'));
    assert.ok(where.OR.some((item) => item.processingStatus === 'PHONE_CHECK_RETRY'));
    return [
      { id: 'fresh', processingStatus: 'DECISION_PENDING', phoneCheckAttempt: null },
      { id: 'retry', processingStatus: 'PHONE_CHECK_RETRY', phoneCheckAttempt: 1 },
      { id: 'stalled', processingStatus: 'DECISION_RUNNING', phoneCheckAttempt: 1, decisionAttemptNumber: 2 },
    ];
  };
  assert.deepEqual(await f.service.reconcilePending(), { scanned: 3, queued: 3, created: 3, reactivated: 0, existing: 0, errors: 0 });
  assert.deepEqual(f.calls.queued, [['fresh', 1, 0], ['retry', 2, 0], ['stalled', 2, 0]]);
});

test('worker-only decision route and recurring recovery are wired without browser credentials', () => {
  const root = join(__dirname, '..');
  const module = readFileSync(join(root, 'apps', 'api', 'src', 'module.ts'), 'utf8');
  const controller = readFileSync(join(root, 'apps', 'api', 'src', 'lead-decision.controller.ts'), 'utf8');
  const worker = readFileSync(join(root, 'services', 'worker', 'src', 'index.mjs'), 'utf8');
  assert.match(module, /LeadDecisionService/);
  assert.match(module, /LeadDecisionController/);
  assert.match(controller, /@Controller\('internal\/lead-decisions'\)/);
  assert.match(controller, /@UseGuards\(AdminTokenGuard\)/);
  assert.match(controller, /reconcilePending/);
  assert.match(worker, /new Worker\(\s*'lead-decisions'/);
  assert.match(worker, /internal\/lead-decisions\/reconcile/);
  assert.match(worker, /lead-decision-reconcile-every-minute/);
});


test('retained failed decisions re-enter waiting once with a fresh BullMQ retry budget', async () => {
  const f = fixture();
  f.prisma.lead.findMany = async () => [f.lead];
  let state = 'failed';
  let retries = 0;
  const job = {
    data: { leadId: f.lead.id, attemptNumber: 1 },
    getState: async () => state,
    retry: async (from, options) => {
      assert.deepEqual(options, { resetAttemptsMade: true, resetAttemptsStarted: true });
      if (state !== from) throw new Error('left expected state');
      state = 'waiting';
      retries++;
    },
  };
  f.service.queue = { getJob: async id => { assert.equal(id, 'lead-decision-lead-1-attempt-1'); return job; } };
  const results = await Promise.all([f.service.reconcilePending(), f.service.reconcilePending()]);
  assert.equal(retries, 1);
  assert.equal(results.reduce((sum, result) => sum + result.queued, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.reactivated, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.existing, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.errors, 0), 0);
});

test('older live decisions do not block later pages of SQL recovery candidates', async () => {
  const f = fixture();
  const createdAt = new Date(0);
  const observed = [];
  f.prisma.lead.findMany = async query => {
    observed.push(query);
    const count = query.where.AND ? 1 : query.take;
    return Array.from({ length: count }, (_,i) => ({
      ...f.lead, createdAt, id: query.where.AND ? 'later' : 'row-' + String(i).padStart(3, '0'),
    }));
  };
  const states = ['delayed','active','waiting'];
  let reads = 0;
  f.service.queue = { getJob: async () => ({ getState: async () => states[(reads++) % states.length] }) };
  const first = await f.service.reconcilePending();
  const second = await f.service.reconcilePending();
  const third = await f.service.reconcilePending();
  assert.deepEqual([first.scanned,second.scanned,third.scanned], [100,1,100]);
  assert.deepEqual([first.existing,second.existing,third.existing], [100,1,100]);
  assert.deepEqual(observed[0].orderBy, [{ createdAt: 'asc' }, { id: 'asc' }]);
  assert.deepEqual(observed[1].where.AND, [{OR: [{ createdAt: { gt: createdAt } }, { createdAt, id: { gt: 'row-099' } }]}]);
});

test('a job from the previous attempt cannot start a now-due replacement decision', async () => {
  const f = fixture(undefined, { processingStatus: 'PHONE_CHECK_RETRY', phoneCheckAttempt: 1, phoneCheckNextAttemptAt: new Date(0) });
  assert.deepEqual(await f.service.process(f.lead.id, 1), { skipped: true, reason: 'stale_attempt' });
  assert.equal(f.calls.phone, 0);
  assert.equal(f.calls.updates.length, 0);
});

test('a concurrent SQL transition between lookup and claim protects the new number and deadline', async () => {
  const f = fixture();
  const read = f.prisma.lead.findUnique;
  f.prisma.lead.findUnique = async () => {
    const snapshot = await read();
    Object.assign(f.lead, { processingStatus: 'PHONE_CHECK_RETRY', phoneCheckAttempt: 1, phoneCheckNextAttemptAt: new Date(Date.now() + 300_000) });
    return snapshot;
  };
  assert.deepEqual(await f.service.process(f.lead.id, 1), { skipped: true, reason: 'already_claimed' });
  assert.equal(f.lead.processingStatus, 'PHONE_CHECK_RETRY');
  assert.equal(f.calls.phone, 0);
});

test('a late subscriber response cannot overwrite a decision held by a replacement lease', async () => {
  const f = fixture();
  f.service.contract.check = async () => {
    f.lead.decisionLeaseUntil = new Date(f.lead.decisionLeaseUntil.getTime() + 1);
    return { status: 'NOT_FOUND', active: false };
  };
  assert.deepEqual(await f.service.process(f.lead.id, 1), { skipped: true, reason: 'lease_lost' });
  assert.equal(f.lead.processingStatus, 'DECISION_RUNNING');
  assert.equal(f.calls.delivery, 0);
  assert.equal(f.calls.events.filter(event => event.type === 'ROUTE_DECISION').length, 0);
});

test('a manually admitted duplicate waits after a negative subscriber check', async () => {
  const f = fixture(undefined, { duplicateReviewStartedAt: new Date() });
  assert.equal((await f.service.process('lead-1', 1)).status, 'AWAITING_MANUAL_SEND');
  assert.equal(f.calls.delivery, 0);
  assert.equal((await f.service.process('lead-1', 1)).skipped, true);
  assert.equal(f.calls.contract, 1);
});
