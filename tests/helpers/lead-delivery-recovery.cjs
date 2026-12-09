const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const { createServer } = require('node:net');
const { createRequire } = require('node:module');
const { setTimeout: sleep } = require('node:timers/promises');

const apiRequire = createRequire(require.resolve('../../apps/api/package.json'));
const { Queue, QueueEvents, Worker } = apiRequire('bullmq');
const { LeadDeliveryService } = apiRequire('./dist/lead-delivery.service.js');
const { LeadDeliveryController } = apiRequire('./dist/lead-delivery.controller.js');
const queueName = 'lead-deliveries';

async function unusedLoopbackPort() {
  const holder = createServer();
  holder.listen(0, '127.0.0.1');
  await once(holder, 'listening');
  const { port } = holder.address();
  await new Promise((resolve, reject) => holder.close(error => error ? reject(error) : resolve()));
  return port;
}

async function consume(job, connection, events, processJob) {
  const worker = new Worker(queueName, processJob, { connection, autorun: false });
  const finished = job.waitUntilFinished(events, 12_000);
  const running = worker.run();
  try {
    return await finished;
  } finally {
    await worker.close();
    await running;
  }
}

async function consumeWithApplicationWorker(t, job, connection, events, controller) {
  const token = randomUUID();
  const calls = [];
  const deliveryPath = '/api/v1/internal/lead-deliveries/' + job.data.leadId;
  const reconcilePath = '/api/v1/internal/lead-deliveries/reconcile';
  const api = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-admin-token'], token);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      calls.push(req.url);
      let result;
      if (req.url === deliveryPath) {
        assert.deepEqual(body, { attemptNumber: 2, retryNumber: 2 });
        assert.equal((await controller.reconcile()).existing, 1, 'a concurrent sweep must preserve the active delivery');
        result = await controller.process(job.data.leadId, body);
      } else if (req.url === reconcilePath) {
        result = await controller.reconcile();
      } else {
        // The same worker also schedules decision maintenance, outside this fixture.
        assert.equal(req.url, '/api/v1/internal/lead-decisions/reconcile');
        result = {};
      }
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  const maintenance = new Queue('maintenance', { connection });
  const maintenanceEvents = new QueueEvents('maintenance', { connection });
  let child;
  try {
    await maintenanceEvents.waitUntilReady();
    const finished = job.waitUntilFinished(events, 20_000);
    child = spawn(process.execPath, [require.resolve('../../services/worker/src/index.mjs')], {
      windowsHide: true, stdio: 'ignore', env: { REDIS_URL: process.env.REDIS_URL,
        API_URL: 'http://127.0.0.1:' + api.address().port + '/api/v1', ADMIN_API_TOKEN: token },
    });
    const result = await finished;
    const deadline = Date.now() + 10_000;
    let scheduler;
    do {
      scheduler = await maintenance.getJobScheduler('lead-delivery-reconcile-every-minute');
      if (scheduler) break;
      await sleep(50);
    } while (Date.now() < deadline);
    assert.equal(scheduler?.pattern, '* * * * *');
    assert.equal(scheduler?.tz, 'UTC');
    assert.equal(scheduler?.name, 'lead-delivery-reconcile');
    const check = await maintenance.add('lead-delivery-reconcile', {});
    assert.equal((await check.waitUntilFinished(maintenanceEvents, 10_000)).scanned, 0);
    assert.ok(calls.includes(reconcilePath));
    assert.equal(calls.filter(path => path === deliveryPath).length, 1);
    t.diagnostic('application worker: authenticated delivery + maintenance POST, UTC minute scheduler installed');
    return result;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    await Promise.all([maintenance.close(), maintenanceEvents.close()]);
    await new Promise(resolve => api.close(resolve));
  }
}

async function testRedisRecovery(t, { prisma, mail, createLead, startReceiver, docker }) {
  const container = 'astro-delivery-redis-' + randomUUID();
  await docker(['run', '--rm', '-d', '--name', container, '--label', 'codex.test=lead-delivery', '--tmpfs', '/data',
    '-p', '127.0.0.1::6379', 'redis:8.10.3-alpine'], 90_000);
  let service, queue, events;
  const previous = process.env.REDIS_URL;
  t.after(async () => {
    try {
      await Promise.all([service?.onModuleDestroy(), queue?.close(), events?.close()]);
    } finally {
      if (previous === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previous;
      await docker(['rm', '-f', container]);
    }
  });
  const { stdout } = await docker(['port', container, '6379/tcp']);
  const port = /^127[.]0[.]0[.]1:(\d+)$/.exec(stdout.trim())?.[1];
  assert.ok(port, 'fixture Redis must be bound to loopback');
  const connection = { host: '127.0.0.1', port: Number(port), maxRetriesPerRequest: null };
  process.env.REDIS_URL = 'redis://127.0.0.1:' + port;
  queue = new Queue(queueName, { connection });
  events = new QueueEvents(queueName, { connection });
  await Promise.all([queue.waitUntilReady(), events.waitUntilReady()]);
  service = new LeadDeliveryService(prisma, mail);
  const controller = new LeadDeliveryController(service);

  for (const priorJob of ['missing', 'completed', 'failed']) {
    await t.test('Redis job ' + priorJob, async t => {
      const lead = await createLead();
      const job1 = 'lead-delivery-' + lead.id + '-attempt-1';
      const job2 = 'lead-delivery-' + lead.id + '-attempt-2';
      const payload = { leadId: lead.id, attemptNumber: 2, retryNumber: 2 };
      const receiverPort = await unusedLoopbackPort();
      process.env.TARIFNIK_API_URL = 'http://127.0.0.1:' + receiverPort + '/recover';
      const interrupted = new Error('fixture process stopped after SQL commit, before queue submission');
      const handoff = t.mock.method(service, 'enqueueTracked', async () => { throw interrupted; });
      const started = Date.now();
      try {
        await assert.rejects(controller.process(lead.id, { attemptNumber: 1, retryNumber: 1 }), interrupted);
        assert.equal(handoff.mock.callCount(), 1);
      } finally {
        handoff.mock.restore();
      }

      const saved = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { deliveryAttempts: true } });
      const [attempt] = saved.deliveryAttempts;
      assert.equal(saved.deliveryAttempts.length, 1);
      assert.deepEqual([attempt.channel, attempt.attemptNumber, attempt.status, attempt.error],
        ['API', 1, 'FAILED', 'TARIFNIK_CONNECT_REFUSED']);
      assert.deepEqual([saved.processingStatus, saved.deliveryNextAttempt, saved.deliveryNextRetryNumber, saved.deliveryRetryBasis],
        ['PENDING', 2, 2, 'PRE_CONNECT_FAILURE']);
      assert.equal(attempt.nextAttemptAt.getTime(), saved.deliveryDueAt.getTime());
      assert.ok(saved.deliveryDueAt.getTime() >= started + 300_000 && saved.deliveryDueAt.getTime() <= Date.now() + 300_000);
      assert.equal(await queue.getJob(job2), undefined);
      assert.equal(await queue.getJob(job1), undefined);
      const early = await service.reconcileDue();
      assert.equal(early.scanned, 0, 'a future deadline must not be recovered early');

      if (priorJob !== 'missing') {
        await service.enqueue(lead.id, 2, 0, 2);
        const earlyJob = await queue.getJob(job2);
        if (priorJob === 'completed') {
          const earlyResult = await consume(earlyJob, connection, events, job =>
            controller.process(job.data.leadId, job.data));
          assert.equal(earlyResult.reason, 'retry_not_due');
        } else {
          await assert.rejects(consume(earlyJob, connection, events, async () => {
            throw new Error('fixture worker interrupted before delivery');
          }), /fixture worker interrupted/);
        }
        assert.equal(await earlyJob.getState(), priorJob);
      }

      // Advance the actual persisted deadline without altering its proof or retry budget.
      const due = new Date(Date.now() - 1_000);
      await prisma.$transaction([
        prisma.lead.update({ where: { id: lead.id }, data: { deliveryDueAt: due } }),
        prisma.leadDeliveryAttempt.update({ where: { id: attempt.id }, data: { nextAttemptAt: due } }),
      ]);
      const receiver = await startReceiver(t, receiverPort);
      const sweeps = await Promise.all([service.reconcileDue(), service.reconcileDue()]);
      assert.ok(sweeps.every(sweep => sweep.errors === 0));
      if (priorJob !== 'missing') assert.equal(sweeps.reduce((total, sweep) => total + sweep.reactivated, 0), 1);
      const recovered = await queue.getJob(job2);
      assert.ok(recovered);
      assert.deepEqual(recovered.data, payload);
      assert.equal(recovered.name, 'deliver');
      assert.equal(await queue.getJob(job1), undefined);
      assert.equal(await queue.getWaitingCount(), 1);

      const result = priorJob === 'missing'
        ? await consumeWithApplicationWorker(t, recovered, connection, events, controller)
        : await consume(recovered, connection, events, async job => {
          assert.deepEqual(job.data, payload);
          // The job is active while SQL still marks its retry due.
          const sweep = await service.reconcileDue();
          assert.equal(sweep.existing, 1);
          return controller.process(job.data.leadId, job.data);
        });
      assert.deepEqual(result, { delivered: true, externalId: 'recovered-fixture' });
      const after = await service.reconcileDue();
      assert.equal(after.scanned, 0);
      assert.equal(await recovered.getState(), 'completed');
      assert.equal(await queue.getWaitingCount(), 0);
      assert.equal(await queue.getDelayedCount(), 0);
      assert.equal(receiver.requests.length, 1);
      assert.equal(receiver.requests[0].method, 'POST');
      assert.equal(receiver.requests[0].path, '/recover');
      assert.equal(JSON.parse(receiver.requests[0].body).phone, lead.phone);
      assert.equal(mail.notifyDeliveryFallback.mock.callCount(), 0);
      const done = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id },
        include: { deliveryAttempts: { orderBy: { attemptNumber: 'asc' } } } });
      assert.equal(done.processingStatus, 'DELIVERED');
      assert.equal(done.externalLeadId, 'recovered-fixture');
      assert.deepEqual([done.deliveryNextAttempt, done.deliveryNextRetryNumber, done.deliveryDueAt, done.deliveryRetryBasis],
        [null, null, null, null]);
      assert.deepEqual(done.deliveryAttempts.map(row => [row.attemptNumber, row.channel, row.status]),
        [[1, 'API', 'FAILED'], [2, 'API', 'SUCCEEDED']]);
      t.diagnostic('SQL retry=2/2; Redis=' + priorJob + ' → completed; recovery POST=1, email=0, SQL=DELIVERED');
    });
  }
}

module.exports = { testRedisRecovery };
