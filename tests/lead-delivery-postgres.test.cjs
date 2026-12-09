const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { resolve } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const root = resolve(__dirname, '..');
const docker = (args, timeout = 20_000) => exec('docker', args, { timeout, windowsHide: true });

async function fixtureDatabase(t) {
  const container = 'astro-delivery-test-' + randomUUID();
  const database = 'delivery_fixture';
  const password = 'delivery-fixture-only';
  await docker(['run', '--rm', '-d', '--name', container, '--label', 'codex.test=lead-delivery',
    '--tmpfs', '/var/lib/postgresql', '-e', 'POSTGRES_DB=' + database, '-e', 'POSTGRES_PASSWORD=' + password,
    '-p', '127.0.0.1::5432', 'postgres:18-alpine'], 90_000);
  t.after(() => docker(['rm', '-f', container]));
  for (let attempt = 0; ; attempt++) {
    try {
      await docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', database]);
      break;
    } catch (error) {
      if (attempt === 59) throw error;
      await sleep(250);
    }
  }
  const { stdout } = await docker(['port', container, '5432/tcp']);
  const port = /^127[.]0[.]0[.]1:(\d+)$/.exec(stdout.trim())?.[1];
  assert.ok(port, 'fixture database must be bound to loopback');
  const url = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/' + database;
  await exec(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--config', 'prisma.config.ts'],
    { cwd: root, env: { ...process.env, DATABASE_URL: url }, timeout: 60_000, windowsHide: true });
  return url;
}

async function makeAddressCheck(prisma) {
  const provider = await prisma.provider.create({ data: { name: 'Test provider', slug: 'fixture-provider' } });
  const site = await prisma.site.create({ data: { providerId: provider.id, name: 'Test site', slug: 'fixture-site' } });
  const region = await prisma.region.create({ data: { siteId: site.id, name: 'Test region', slug: 'fixture-region' } });
  const city = await prisma.city.create({ data: { siteId: site.id, regionId: region.id, name: 'Test city', slug: 'fixture-city' } });
  const address = 'Test city, Test street 1';
  return prisma.addressCheck.create({ data: {
    siteId: site.id, cityId: city.id, address, status: 'AVAILABLE',
    response: {
      integration: 'tarifnik', targetProviderId: '8', providers: { 8: 'Test provider' },
      hasAnyProvider: true, hasTargetProvider: true,
      suggestion: { value: address, unrestricted_value: address, data: { house: '1' } },
    },
  } });
}

async function startReceiver(t, port = 0) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, method: req.method, body: Buffer.concat(chunks).toString('utf8') });
    if (req.url === '/lost-response') {
      // The receiver has read the complete POST. The caller never sees an acknowledgement.
      req.socket.destroy();
      return;
    }
    res.setHeader('content-type', 'application/json');
    const responses = {
      '/duplicate': { result: 'created_duplicate', appeal_id: 'accepted-fixture' },
      '/recover': { result: 'created', appeal_id: 'recovered-fixture' },
    };
    res.end(JSON.stringify(responses[req.url] ?? { result: 'ok' }));
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return { requests, origin: 'http://127.0.0.1:' + server.address().port };
}

test('Tarifnik acknowledgement and repeated delivery jobs with PostgreSQL and a loopback receiver', {
  timeout: 180_000,
  skip: process.env.LEAD_DELIVERY_POSTGRES !== '1' && 'Set LEAD_DELIVERY_POSTGRES=1 for the isolated Docker fixture',
}, async t => {
  const { PrismaService } = require('../apps/api/dist/prisma.service.js');
  const { LeadDeliveryService } = require('../apps/api/dist/lead-delivery.service.js');
  const { LeadDeliveryController } = require('../apps/api/dist/lead-delivery.controller.js');
  const { CrmLeadsController } = require('../apps/api/dist/crm-leads.controller.js');
  let prisma;
  let delivery;
  t.after(async () => {
    try {
      await delivery?.onModuleDestroy();
    } finally {
      await prisma?.onModuleDestroy();
    }
  });
  const receiver = await startReceiver(t);
  const databaseUrl = await fixtureDatabase(t);
  const settings = {
    DATABASE_URL: databaseUrl, REDIS_URL: '', TARIFNIK_API_URL: receiver.origin,
    TARIFNIK_API_KEY: 'fixture-only', TARIFNIK_UTM_CAMPAIGN: 'fixture', TARIFNIK_TARGET_PROVIDER_ID: '8',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  prisma = new PrismaService();
  const mail = { notifyDeliveryFallback: t.mock.fn(async () => {}) };
  delivery = new LeadDeliveryService(prisma, mail);
  const enqueue = t.mock.method(delivery, 'enqueue', async () => {});
  const controller = new LeadDeliveryController(delivery);
  const address = await makeAddressCheck(prisma);
  const createLead = () => prisma.lead.create({ data: {
    siteId: address.siteId, cityId: address.cityId, addressCheckId: address.id,
    phone: '79000000000', processingStatus: 'PENDING', contractResult: { status: 'NOT_FOUND', active: false },
  } });

  for (const [path, expectedStatus, expectedAttempt, expectedError] of [
    ['/lost-response', 'DELIVERY_API_OUTCOME_UNKNOWN', 'OUTCOME_UNKNOWN', 'TARIFNIK_TRANSPORT_OUTCOME_UNKNOWN'],
    ['/ambiguous-2xx', 'DELIVERY_API_OUTCOME_UNKNOWN', 'OUTCOME_UNKNOWN', 'TARIFNIK_UNEXPECTED_RESPONSE'],
    ['/duplicate', 'DELIVERED', 'SUCCEEDED', null],
  ]) {
    await t.test(path, async t => {
      const start = receiver.requests.length;
      const lead = await createLead();
      process.env.TARIFNIK_API_URL = receiver.origin + path;
      const job = { attemptNumber: 1, retryNumber: 1 };
      const first = await controller.process(lead.id, job);
      assert.deepEqual(first, path === '/duplicate'
        ? { delivered: true, externalId: 'accepted-fixture' }
        : { delivered: false, outcomeUnknown: true });
      const replay = await controller.process(lead.id, job);
      assert.equal(replay.skipped, true);

      const sent = receiver.requests.slice(start);
      assert.equal(sent.length, 1, 'replaying the same worker job must not generate a second POST');
      assert.equal(sent[0].method, 'POST');
      assert.equal(sent[0].path, path);
      assert.equal(JSON.parse(sent[0].body).phone, lead.phone);
      const saved = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { deliveryAttempts: true } });
      assert.equal(saved.processingStatus, expectedStatus);
      assert.equal(saved.externalLeadId, path === '/duplicate' ? 'accepted-fixture' : null);
      assert.equal(saved.externalStatus, path === '/duplicate' ? 'created_duplicate' : null);
      assert.deepEqual([saved.deliveryNextAttempt, saved.deliveryNextRetryNumber, saved.deliveryDueAt, saved.deliveryRetryBasis],
        [null, null, null, null], 'terminal or unconfirmed outcomes must not authorize later retries');
      assert.deepEqual(saved.deliveryAttempts.map(row => [row.channel, row.attemptNumber, row.status, row.nextAttemptAt]),
        [['API', 1, expectedAttempt, null]]);
      assert.equal(saved.deliveryAttempts[0].error, expectedError);
      assert.equal(enqueue.mock.callCount(), 0, 'no automatic retry should be scheduled');
      assert.equal(mail.notifyDeliveryFallback.mock.callCount(), 0, 'no fallback mail should be sent');
      t.diagnostic('POST=1, replay POST=0, queue=0, email=0, SQL=' + saved.processingStatus + '/' + expectedAttempt);
    });
  }

  const { testRedisRecovery } = require('./helpers/lead-delivery-recovery.cjs');
  await t.test('recover committed retry intents in BullMQ', t =>
    testRedisRecovery(t, { prisma, mail, createLead, startReceiver, docker }));

  const crm = new CrmLeadsController(prisma, delivery);
  for (const outcome of ['ABSENT', 'FOUND', 'UNRESOLVED']) {
    await t.test('operator reconciliation: ' + outcome, async t => {
      const lead = await createLead();
      process.env.TARIFNIK_API_URL = receiver.origin + '/lost-response';
      assert.deepEqual(await controller.process(lead.id, { attemptNumber: 1 }), { delivered: false, outcomeUnknown: true });
      // Move only fixture timestamps past the grace period for in-flight work.
      const aged = new Date(Date.now() - 3 * 60_000);
      await prisma.$transaction([
        prisma.lead.update({ where: { id: lead.id }, data: { updatedAt: aged } }),
        prisma.leadDeliveryAttempt.updateMany({ where: { leadId: lead.id }, data: { createdAt: aged } }),
      ]);
      const start = receiver.requests.length;
      const queuedBefore = enqueue.mock.callCount();
      const body = { outcome, reason: 'Receiver checked the synthetic appeal', expectedUpdatedAt: aged.toISOString(),
        ...(outcome === 'FOUND' ? { externalId: 'operator-confirmed-fixture' } : {}) };
      const review = actor => crm.reconcileDelivery(lead.id, body, { user: { id: actor } });
      if (outcome === 'ABSENT') {
        const results = await Promise.allSettled([review('fixture-operator-1'), review('fixture-operator-2')]);
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        assert.deepEqual(results.filter(result => result.status === 'rejected').map(r => r.reason.getStatus?.()), [409]);
      } else {
        await review('fixture-operator-1');
      }
      const saved = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { decisionEvents: true } });
      const [audit] = saved.decisionEvents;
      assert.equal(saved.decisionEvents.length, 1);
      assert.equal(audit.type, 'DELIVERY_RECONCILIATION');
      assert.equal(audit.outcome, outcome);
      assert.match(audit.actorId, /^fixture-operator-[12]$/);
      assert.equal(audit.attemptNumber, 1);
      assert.equal(audit.evidence.reason, body.reason);
      const queued = enqueue.mock.calls.slice(queuedBefore).map(call => call.arguments);
      if (outcome === 'ABSENT') {
        assert.equal(saved.processingStatus, 'PENDING');
        assert.deepEqual(queued, [[lead.id, 2, 0, 1]]);
        assert.deepEqual([saved.deliveryNextAttempt, saved.deliveryNextRetryNumber, saved.deliveryRetryBasis],
          [2, 1, 'OPERATOR_VERIFIED_ABSENT']);
        assert.ok(saved.deliveryDueAt instanceof Date);
      } else {
        assert.deepEqual(queued, []);
        assert.deepEqual([saved.deliveryNextAttempt, saved.deliveryNextRetryNumber, saved.deliveryDueAt, saved.deliveryRetryBasis],
          [null, null, null, null]);
        assert.equal(saved.processingStatus, outcome === 'FOUND' ? 'DELIVERED' : 'DELIVERY_API_OUTCOME_UNKNOWN');
        assert.equal(saved.externalLeadId, body.externalId ?? null);
      }
      assert.equal(receiver.requests.length - start, 0);
      assert.equal(mail.notifyDeliveryFallback.mock.callCount(), 0);
      t.diagnostic('reconciliation POST=0, email=0, audit=1, queue=' + queued.length + ', SQL=' + saved.processingStatus);
    });
  }
});
