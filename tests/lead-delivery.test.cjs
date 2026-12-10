const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { LeadDeliveryService } = require('../apps/api/dist/lead-delivery.service.js');

const suggestion = {
  value: 'г Казань, ул Тестовая, д 1',
  unrestricted_value: '420000, Республика Татарстан, г Казань, ул Тестовая, д 1',
  data: { city: 'Казань', house: '1', fias_id: 'test-house-fias' },
};

function lead(overrides = {}) {
  return {
    id: 'lead-1',
    processingStatus: 'PENDING',
    deliveryKey: 'delivery-key',
    deliveryDueAt: null, deliveryNextAttempt: null, deliveryNextRetryNumber: null, deliveryRetryBasis: null,
    createdAt: new Date('2026-09-10T00:00:00.000Z'),
    phone: '+7 (900) 000-00-00',
    name: 'Иван',
    address: suggestion.value,
    objectType: 'house',
    source: 'website',
    pageUrl: 'https://partner.example.test/kazan/',
    utm: { utm_source: 'test' },
    city: { name: 'Казань', slug: 'kazan' },
    page: null,
    tariff: null,
    site: { id: 'site-1' },
    contractResult: { status: 'NOT_FOUND', active: false },
    addressCheck: {
      response: {
        integration: 'tarifnik',
        suggestion,
        providers: { 8: 'Дом.ру' },
        targetProviderId: '8',
        hasAnyProvider: true,
        hasTargetProvider: true,
      },
    },
    ...overrides,
  };
}

function fixture(record) {
  const attempts = [];
  const attemptUpdates = [];
  const updates = [];
  function matches(value, condition) {
    if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
    if (!condition || typeof condition !== 'object') return value === condition;
    return Object.entries(condition).every(([op, expected]) => {
      if (op === 'in') return expected.includes(value);
      if (op === 'equals') return matches(value, expected);
      if (op === 'lte') return value <= expected;
      if (op === 'gt') return value > expected;
      if (op === 'gte') return value >= expected;
      throw new Error('Unsupported mock predicate: ' + op);
    });
  }
  function matchesAttempt(item, condition) {
    return Object.entries(condition).every(([key, value]) => matches(item[key], value));
  }
  const prisma = {
    lead: {
      findUnique: async () => ({
        ...record, deliveryAttempts: attempts.filter(item => ['API', 'EMAIL'].includes(item.channel))
          .slice().reverse().sort((a,b) => b.attemptNumber - a.attemptNumber).slice(0,1),
      }),
      update: async ({ data }) => { updates.push(data); Object.assign(record, data); return record; },
      updateMany: async ({ where, data }) => {
        for (const [field, condition] of Object.entries(where)) {
          if (field === 'deliveryAttempts') {
            if (condition.none && attempts.some(item => matchesAttempt(item, condition.none))) return { count: 0 };
            if (condition.some && !attempts.some(item => matchesAttempt(item, condition.some))) return { count: 0 };
          } else if (!matches(record[field], condition)) return { count: 0 };
        }
        updates.push(data);
        Object.assign(record, data);
        return { count: 1 };
      },
    },
    leadDeliveryAttempt: {
      create: async ({ data }) => {
        if (attempts.some((attempt) => attempt.leadId === data.leadId && attempt.attemptNumber === data.attemptNumber && attempt.channel === data.channel)) {
          throw new Error('Unique constraint failed on (leadId, attemptNumber, channel)');
        }
        attempts.push(data);
        return data;
      },
      count: async ({ where }) => attempts.filter((attempt) => attempt.leadId === where.leadId && attempt.channel === where.channel).length,
      update: async ({ where, data }) => {
        attemptUpdates.push({ where, data });
        const key = where.leadId_attemptNumber_channel;
        const attempt = attempts.find((item) => item.leadId === key.leadId && item.attemptNumber === key.attemptNumber && item.channel === key.channel);
        if (!attempt) throw new Error('Delivery attempt not found');
        Object.assign(attempt, data);
        return attempt;
      },
    },
    $transaction: async (operations) => {
      if (typeof operations !== 'function') return Promise.all(operations);
      const beforeLead = { ...record };
      const beforeAttempts = attempts.map((attempt) => ({ ...attempt }));
      try {
        return await operations(prisma);
      } catch (error) {
        Object.assign(record, beforeLead);
        attempts.splice(0, attempts.length, ...beforeAttempts);
        throw error;
      }
    },
  };
  const notifications = { notifyDeliveryFallback: async () => {} };
  const service = new LeadDeliveryService(prisma, notifications);
  service.logger = { warn() {}, error() {} };
  return { service, prisma, attempts, attemptUpdates, updates };
}

test('BullMQ delivery job uses a deterministic custom id without forbidden colons', async () => {
  const f = fixture(lead());
  let queued;
  f.service.queue = {
    add: async (name, data, options) => { queued = { name, data, options }; },
  };

  await f.service.enqueue('lead-1', 1, 0, 1);

  assert.equal(queued.name, 'deliver');
  assert.deepEqual(queued.data, { leadId: 'lead-1', attemptNumber: 1, retryNumber: 1 });
  assert.equal(queued.options.jobId, 'lead-delivery-lead-1-attempt-1');
  assert.doesNotMatch(queued.options.jobId, /:/);
});

test('lead delivery worker forwards both the global attempt and retry-cycle numbers', () => {
  const workerSource = readFileSync(join(__dirname, '..', 'services', 'worker', 'src', 'index.mjs'), 'utf8');

  assert.match(workerSource, /JSON\.stringify\(\{\s*attemptNumber:\s*job\.data\.attemptNumber,\s*retryNumber:\s*job\.data\.retryNumber\s*\}\)/);
});

test('delivery refuses a persisted phone result that did not pass DaData', async () => {
  for (const phoneCheckStatus of ['PENDING', 'RUNNING', 'RETRYING', 'REJECTED', 'FAILED']) {
    const record = lead({ phoneCheckStatus, phoneCheckQc: phoneCheckStatus === 'REJECTED' ? 1 : null, phoneCheckNormalized: null });
    const f = fixture(record);
    assert.deepEqual(await f.service.process(record.id, 1), { skipped: true, reason: 'phone_not_verified' });
    assert.equal(record.processingStatus, 'MANUAL_CHECK_API');
    assert.equal(f.attempts.length, 0);
  }
});

test('queue enqueue failure is persisted and changes the lead to an actionable status', async () => {
  const f = fixture(lead());
  assert.equal(typeof f.service.enqueueTracked, 'function', 'LeadDeliveryService.enqueueTracked must exist');
  f.service.enqueue = async () => { throw new Error('Redis unavailable'); };

  const result = await f.service.enqueueTracked('lead-1', 1, 0, 1);

  assert.deepEqual(result, { queued: false, processingStatus: 'DELIVERY_QUEUE_ERROR' });
  assert.equal(f.attempts[0].channel, 'QUEUE');
  assert.equal(f.attempts[0].status, 'FAILED');
  assert.equal(f.attempts[0].error, 'DELIVERY_QUEUE_UNAVAILABLE');
  assert.equal(f.updates.at(-1).processingStatus, 'DELIVERY_QUEUE_ERROR');
});

test('in-process fallback preserves the retry number', async () => {
  const f = fixture(lead());
  const processed = [];
  f.service.process = async (...args) => { processed.push(args); };

  await f.service.enqueue('lead-1', 4, 0, 2);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(processed, [['lead-1', 4, 2]]);
});

test('delivery refuses a non-sales reason even if a stale job sees PENDING', async () => {
  const f = fixture(lead({ reasonRoute: 'NON_SALES' }));
  const result = await f.service.process('lead-1', 1, 1);
  assert.deepEqual(result, { skipped: true, reason: 'non_sales_reason' });
  assert.equal(f.updates.at(-1).processingStatus, 'NON_SALES_NOT_SENT');
  assert.equal(f.attempts.length, 0);
});

test('delivery refuses a manual comment outcome even if a stale job sees PENDING', async () => {
  const f = fixture(lead({ commentAnalysisOutcome: 'MANUAL_REVIEW' }));
  const result = await f.service.process('lead-1', 1, 1);
  assert.deepEqual(result, { skipped: true, reason: 'comment_manual_review' });
  assert.equal(f.updates.at(-1).processingStatus, 'MANUAL_CHECK');
  assert.equal(f.attempts.length, 0);
});

async function withDeliveryEnvironment(callback) {
  const names = ['REDIS_URL', 'TARIFNIK_API_URL', 'TARIFNIK_API_KEY', 'TARIFNIK_UTM_CAMPAIGN', 'TARIFNIK_TARGET_PROVIDER_ID'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const originalFetch = global.fetch;
  try {
    delete process.env.REDIS_URL;
    process.env.TARIFNIK_API_URL = 'https://dealers-api.tarifnik.test/api/v3.0/appeal/create';
    process.env.TARIFNIK_API_KEY = 'test-token';
    process.env.TARIFNIK_UTM_CAMPAIGN = 'test';
    process.env.TARIFNIK_TARGET_PROVIDER_ID = '8';
    await callback();
  } finally {
    global.fetch = originalFetch;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

test('Tarifnik delivery sends only the official appeal/create payload and validates success', async () => {
  await withDeliveryEnvironment(async () => {
    const f = fixture(lead());
    global.fetch = async (url, options) => {
      assert.equal((await f.prisma.lead.findUnique()).processingStatus, 'DELIVERY_API_OUTCOME_UNKNOWN', 'durable uncertainty marker precedes the external call');
      assert.equal(String(url), process.env.TARIFNIK_API_URL);
      assert.equal(options.headers.authorization, 'Bearer test-token');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers['idempotency-key'], undefined);
      assert.deepEqual(JSON.parse(options.body), {
        utm_campaign: 'test',
        phone: '79000000000',
        belong_type: 'house',
        suggestion,
        name: 'Иван',
      });
      return new Response(JSON.stringify({ result: 'created', appeal_id: 'appeal-uuid' }), { status: 200 });
    };

    const result = await f.service.process('lead-1', 1);

    assert.deepEqual(result, { delivered: true, externalId: 'appeal-uuid' });
    assert.equal(f.attempts[0].status, 'SUCCEEDED');
    assert.equal(f.updates.at(-1).processingStatus, 'DELIVERED');
    assert.equal(f.updates.at(-1).externalStatus, 'created');
  });
});

test('accepted Tarifnik response followed by a DB failure remains uncertain without fallback or resend', async () => {
  await withDeliveryEnvironment(async () => {
    const currentLead = lead();
    const f = fixture(currentLead);
    const updateAttempt = f.prisma.leadDeliveryAttempt.update;
    let fetchCalls = 0;
    let fallbackCalls = 0;
    f.prisma.leadDeliveryAttempt.update = async (args) => {
      if (args.data.status === 'SUCCEEDED') throw new Error('Database unavailable after accepted appeal');
      return updateAttempt(args);
    };
    f.service.notifications.notifyDeliveryFallback = async () => { fallbackCalls += 1; };
    global.fetch = async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ result: 'created', appeal_id: 'accepted-appeal' }), { status: 200 });
    };

    assert.deepEqual(await f.service.process('lead-1', 1), { delivered: false, outcomeUnknown: true });
    assert.equal(currentLead.processingStatus, 'DELIVERY_API_OUTCOME_UNKNOWN');
    assert.deepEqual(f.attempts.map((attempt) => [attempt.channel, attempt.status, attempt.attemptNumber]), [['API', 'OUTCOME_UNKNOWN', 1]]);
    assert.equal(fallbackCalls, 0);
    assert.deepEqual(await f.service.process('lead-1', 1), { skipped: true, reason: 'DELIVERY_API_OUTCOME_UNKNOWN' });
    assert.equal(fetchCalls, 1, 'a replay must not submit the accepted appeal again');
  });
});

test('Tarifnik delivery refuses a pending lead without verified target coverage', async () => {
  await withDeliveryEnvironment(async () => {
    const f = fixture(lead({ addressCheck: null }));
    let fetchCalls = 0;
    global.fetch = async () => { fetchCalls += 1; throw new Error('must not send'); };

    const result = await f.service.process('lead-1', 1);

    assert.deepEqual(result, { skipped: true, reason: 'coverage_not_verified' });
    assert.equal(fetchCalls, 0);
    assert.equal(f.updates.at(-1).processingStatus, 'MANUAL_CHECK_API');
  });
});

test('Tarifnik delivery refuses a pending lead without a verified negative subscriber result', async () => {
  await withDeliveryEnvironment(async () => {
    for (const contractResult of [
      null,
      { status: 'ERROR', active: null },
      { status: 'ACTIVE', active: true },
      { status: 'REGIONAL_NOT_FOUND', active: null, response: { contacts: [] } },
    ]) {
      const f = fixture(lead({ contractResult }));
      let fetchCalls = 0;
      global.fetch = async () => { fetchCalls += 1; throw new Error('must not send'); };

      const result = await f.service.process('lead-1', 1);

      assert.deepEqual(result, { skipped: true, reason: 'subscriber_not_verified' });
      assert.equal(fetchCalls, 0);
      assert.equal(f.updates.at(-1).processingStatus, 'MANUAL_CHECK_API');
    }
  });
});

test('Tarifnik and email are not called when the durable API uncertainty marker cannot be written', async () => {
  await withDeliveryEnvironment(async () => {
    const f = fixture(lead());
    let fallbackCalls = 0;
    let apiCalls = 0;
    f.service.notifications.notifyDeliveryFallback = async () => { fallbackCalls += 1; };
    f.prisma.lead.updateMany = async () => { throw new Error('Database unavailable before API call'); };
    global.fetch = async () => { apiCalls += 1; return new Response('{}', { status: 403 }); };

    await assert.rejects(f.service.process('lead-1', 1), /Database unavailable before API call/);
    assert.equal(apiCalls, 0);
    assert.equal(fallbackCalls, 0);
  });
});


test('unconfirmed results keep the API attempt unknown and never invoke either delivery channel again', async () => {
  await withDeliveryEnvironment(async () => {
    const failures = [
      () => new Response('bad json', { status: 200 }),
      () => Response.json({ result: 'created' }),
      () => Response.json({ result: 'unexpected', appeal_id: 'accepted' }),
      () => new Response(null, { status: 307, headers: { location: 'https://other.invalid' } }),
      ...[403, 408, 425, 429, 500, 503].map(status => () => Response.json({}, { status })),
      () => Response.json({ message: 'validation without phone evidence' }, { status: 422 }),
      () => { throw new DOMException('timeout', 'TimeoutError'); },
      () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) }); },
      () => ({ status: 200, json: async () => { throw new Error('lost accepted response'); } }),
    ];
    for (const fail of failures) {
      const row = lead();
      const f = fixture(row);
      let calls = 0;
      global.fetch = async () => { calls++; return fail(); };
      f.service.enqueue = async () => assert.fail('must not queue another appeal');
      f.service.notifications.notifyDeliveryFallback = async () => assert.fail('must not send a fallback');
      assert.deepEqual(await f.service.process(row.id, 1), { delivered: false, outcomeUnknown: true });
      assert.equal(row.processingStatus, 'DELIVERY_API_OUTCOME_UNKNOWN');
      assert.equal(f.attempts[0].status, 'OUTCOME_UNKNOWN');
      assert.match(f.attempts[0].error, /^TARIFNIK_/);
      assert.equal(row.deliveryDueAt, null);
      await f.service.process(row.id, 1);
      assert.equal(calls, 1);
    }
  });
});

test('phone validation rejection requires correction and never forwards the rejected number', async () => {
  await withDeliveryEnvironment(async () => {
    const row = lead();
    const f = fixture(row);
    global.fetch = async () => Response.json({ message: 'Validation failed', errors: { phone: ['invalid'] } }, { status: 422 });
    f.service.notifications.notifyDeliveryFallback = async () => assert.fail('must not forward an invalid number');
    assert.deepEqual(await f.service.process(row.id, 1), { delivered: false, correctionRequired: true });
    assert.equal(row.processingStatus, 'MANUAL_CHECK');
    assert.equal(f.attempts[0].error, 'TARIFNIK_PHONE_REJECTED_422');
  });
});

function connectionRefused() {
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED', syscall: 'connect' }) });
}

function setDue(row, attempts) {
  row.deliveryDueAt = attempts.at(-1).nextAttemptAt = new Date(Date.now() - 10);
}

test('proven connection refusal persists due time, basis and retry budget even when redis is unavailable', async () => {
  await withDeliveryEnvironment(async () => {
    const row = lead();
    const f = fixture(row);
    let calls = 0;
    global.fetch = async () => { calls++; return connectionRefused(); };
    f.service.enqueue = async () => { throw new Error('offline'); };
    const first = await f.service.process(row.id, 1);
    assert.equal(first.retryAt, row.deliveryDueAt.toISOString());
    assert.equal(first.retryAt, f.attempts[0].nextAttemptAt.toISOString());
    assert.deepEqual([row.processingStatus, row.deliveryNextAttempt, row.deliveryNextRetryNumber, row.deliveryRetryBasis],
      ['PENDING', 2, 2, 'PRE_CONNECT_FAILURE']);
    assert.equal((await f.service.process(row.id, 2, 2)).reason, 'retry_not_due');
    setDue(row, f.attempts);
    assert.equal((await f.service.process(row.id, 1, 1)).reason, 'stale_attempt');
    assert.equal((await f.service.process(row.id, 2, 1)).reason, 'stale_attempt');
    assert.equal(calls, 1);
    global.fetch = async () => { calls++; return Response.json({ result: 'created_duplicate', appeal_id: 'confirmed' }); };
    assert.deepEqual(await f.service.process(row.id, 2, 2), { delivered: true, externalId: 'confirmed' });
    assert.equal(calls, 2);
    assert.equal(row.deliveryNextAttempt, null);
    assert.equal(row.deliveryDueAt, null);
  });
});

test('formerly scheduled retries without durable authorization require operator verification', async () => {
  await withDeliveryEnvironment(async () => {
    const row = lead();
    const f = fixture(row);
    f.attempts.push({ leadId: row.id, attemptNumber: 1, channel: 'API', status: 'FAILED', nextAttemptAt: new Date() });
    global.fetch = async () => assert.fail('legacy job must not send');
    assert.deepEqual(await f.service.process(row.id, 2, 2), { skipped: true, reason: 'delivery_requires_verification' });
    assert.equal(row.processingStatus, 'DELIVERY_API_OUTCOME_UNKNOWN');
  });
});

test('late result from a superseded API attempt cannot overwrite the next attempt', async () => {
  await withDeliveryEnvironment(async () => {
    const row = lead();
    const f = fixture(row);
    global.fetch = async () => {
      row.processingStatus = 'PENDING';
      row.deliveryNextAttempt = 2; row.deliveryNextRetryNumber = 1;
      row.deliveryDueAt = new Date(0); row.deliveryRetryBasis = 'OPERATOR_VERIFIED_ABSENT';
      global.fetch = async () => Response.json({}, { status: 500 });
      assert.equal((await f.service.process(row.id, 2, 1)).outcomeUnknown, true);
      return Response.json({ result: 'created', appeal_id: 'late' });
    };
    assert.equal((await f.service.process(row.id, 1)).reason, 'stale_result');
    assert.equal(row.processingStatus, 'DELIVERY_API_OUTCOME_UNKNOWN');
    assert.equal(f.attempts[0].status, 'OUTCOME_UNKNOWN');
    assert.equal(f.attempts[1].error, 'TARIFNIK_HTTP_500_OUTCOME_UNKNOWN');
  });
});

test('fallback is attempted only after the authorized pre-connect retry budget is exhausted', async () => {
  await withDeliveryEnvironment(async () => {
    for (const confirmed of [true, false]) {
      const row = lead();
      const f = fixture(row);
      let fallbackCalls = 0;
      f.service.enqueue = async () => {};
      f.service.notifications.notifyDeliveryFallback = async () => {
        fallbackCalls++;
        if (!confirmed) throw new Error('confirmation lost');
      };
      global.fetch = async () => connectionRefused();
      await f.service.process(row.id, 1);
      setDue(row, f.attempts);
      await f.service.process(row.id, 2, 2);
      setDue(row, f.attempts);
      const result = await f.service.process(row.id, 3, 3);
      assert.equal(confirmed ? result.fallback : result.outcomeUnknown, true);
      assert.equal(row.processingStatus, confirmed ? 'DELIVERY_ERROR_EMAIL_SENT' : 'DELIVERY_EMAIL_OUTCOME_UNKNOWN');
      assert.equal(f.attempts.at(-1).channel, 'EMAIL');
      await f.service.process(row.id, 3, 3);
      assert.equal(fallbackCalls, 1);
    }
  });
});

test('a late Redis error does not revert an already claimed first attempt', async () => {
  const row = lead({ processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN' });
  const f = fixture(row);
  f.service.enqueue = async () => { throw new Error('queue connection lost'); };
  assert.deepEqual(await f.service.enqueueTracked(row.id), { queued: false, processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN' });
  assert.equal(f.attempts.length, 0);
});

test('operator verification can authorize the first numbered attempt when old delivery history is missing', async () => {
  await withDeliveryEnvironment(async () => {
    const row = lead({
      deliveryNextAttempt: 1, deliveryNextRetryNumber: 1,
      deliveryDueAt: new Date(0), deliveryRetryBasis: 'OPERATOR_VERIFIED_ABSENT',
    });
    const f = fixture(row);
    global.fetch = async () => Response.json({ result: 'created', appeal_id: 'accepted' });
    assert.deepEqual(await f.service.process(row.id, 1, 1), { delivered: true, externalId: 'accepted' });
    assert.equal(row.deliveryRetryBasis, null);
    assert.equal(f.attempts.length, 1);
  });
});

test('a failed SQL acknowledgement after a confirmed fallback keeps the email outcome unknown', async () => {
  await withDeliveryEnvironment(async () => {
    const row = lead();
    const f = fixture(row);
    f.service.enqueue = async () => {};
    global.fetch = async () => connectionRefused();
    let mailCalls = 0;
    f.service.notifications.notifyDeliveryFallback = async () => { mailCalls++; };
    await f.service.process(row.id, 1);
    setDue(row, f.attempts);
    await f.service.process(row.id, 2, 2);
    setDue(row, f.attempts);
    const createAttempt = f.prisma.leadDeliveryAttempt.create;
    f.prisma.leadDeliveryAttempt.create = async args => {
      if (args.data.channel === 'EMAIL') throw new Error('lost database connection');
      return createAttempt(args);
    };
    await assert.rejects(f.service.process(row.id, 3, 3), /lost database connection/);
    assert.equal(row.processingStatus, 'DELIVERY_EMAIL_OUTCOME_UNKNOWN');
    assert.equal(f.attempts.some(attempt => attempt.channel === 'EMAIL'), false);
    await f.service.process(row.id, 3, 3);
    assert.equal(mailCalls, 1);
  });
});

function dueRow(id, due = new Date(0)) {
  return { id, deliveryDueAt: due, deliveryNextAttempt: 2, deliveryNextRetryNumber: 2 };
}

test('reconciliation selects only due permitted PENDING intents and submits the stored retry budget', async () => {
  const f = fixture(lead());
  const now = new Date();
  f.prisma.lead.findMany = async query => {
    assert.equal(query.where.processingStatus, 'PENDING');
    assert.deepEqual(query.where.deliveryDueAt, { lte: now });
    assert.deepEqual(query.where.deliveryNextAttempt, { gt: 0 });
    assert.deepEqual(query.where.OR, [
      { deliveryRetryBasis: 'OPERATOR_VERIFIED_ABSENT', deliveryNextRetryNumber: 1 },
    { deliveryRetryBasis: 'MANUAL_FIRST_SEND', deliveryNextAttempt: 1, deliveryNextRetryNumber: 1 },
      { deliveryRetryBasis: 'PRE_CONNECT_FAILURE', deliveryNextRetryNumber: { in: [2,3] } },
    ]);
    assert.ok(query.take > 0 && query.take <= 100);
    return [dueRow('a')];
  };
  let created;
  f.service.queue = {
    getJob: async () => null,
    add: async (name, data, options) => { created = { name, data, options }; },
  };
  assert.deepEqual(await f.service.reconcileDue(now), { scanned: 1, submitted: 1, reactivated: 0, existing: 0, errors: 0 });
  assert.equal(created.name, 'deliver');
  assert.equal(created.options.jobId, 'lead-delivery-a-attempt-2');
  assert.deepEqual(created.data, { leadId: 'a', attemptNumber: 2, retryNumber: 2 });
  assert.deepEqual(f.updates, []);
});

test('reconciliation preserves live jobs and repairs retained finished jobs before reactivation', async () => {
  const f = fixture(lead());
  for (const state of ['waiting', 'delayed', 'active', 'completed', 'failed']) {
    f.prisma.lead.findMany = async () => [dueRow('a')];
    const expected = { leadId: 'a', attemptNumber: 2, retryNumber: 2 };
    const calls = [];
    const job = {
      data: { leadId: 'a', attemptNumber: 2, retryNumber: 1 },
      getState: async () => state,
      updateData: async data => { calls.push('data'); assert.deepEqual(data, expected); },
      retry: async (previous, options) => {
        calls.push('retry');
        assert.equal(previous, state);
        assert.equal(options.resetAttemptsMade, true);
      },
    };
    f.service.queue = { getJob: async id => { assert.equal(id, 'lead-delivery-a-attempt-2'); return job; } };
    const result = await f.service.reconcileDue();
    if (['failed','completed'].includes(state)) {
      assert.deepEqual(calls, ['data','retry']);
      assert.equal(result.reactivated, 1);
    } else {
      assert.deepEqual(calls, state === 'active' ? [] : ['data']);
      assert.equal(result.existing, 1);
    }
    assert.equal(result.submitted, 0);
    assert.equal(result.errors, 0);
  }
});

test('two recoveries racing on the same finished job count one reactivation', async () => {
  const f = fixture(lead());
  f.prisma.lead.findMany = async () => [dueRow('a')];
  let state = 'failed';
  const job = {
    data: { leadId: 'a', attemptNumber: 2, retryNumber: 2 },
    getState: async () => state,
    retry: async previous => {
      if (state !== previous) throw new Error('not in expected set');
      state = 'waiting';
    },
  };
  f.service.queue = { getJob: async () => job };
  const results = await Promise.all([f.service.reconcileDue(), f.service.reconcileDue()]);
  assert.equal(results.reduce((n,r) => n + r.reactivated, 0), 1);
  assert.equal(results.reduce((n,r) => n + r.existing, 0), 1);
  assert.equal(results.reduce((n,r) => n + r.errors, 0), 0);
});

test('recovery advances past a full stuck page and returns to the oldest due group', async () => {
  const f = fixture(lead());
  const seen = [];
  const due = new Date(0);
  f.prisma.lead.findMany = async query => {
    seen.push(query);
    if (seen.length === 2) return [dueRow('z',due)];
    return Array.from({length: query.take}, (_,i) => dueRow(String(i).padStart(3,'0'), due));
  };
  f.service.queue = {
    getJob: async id => {
      if (id.includes('-z-')) return null;
      throw new Error('isolated failure');
    },
    add: async () => {},
  };
  const a = await f.service.reconcileDue();
  const b = await f.service.reconcileDue();
  await f.service.reconcileDue();
  assert.equal(a.errors, a.scanned);
  assert.equal(b.submitted, 1);
  assert.deepEqual(seen[1].where.AND, [{OR: [
    {deliveryDueAt: {gt: due}},
    {deliveryDueAt: due, id: {gt: String(seen[0].take-1).padStart(3,'0')}},
  ]}]);
  assert.equal(seen[2].where.AND, undefined);
});
