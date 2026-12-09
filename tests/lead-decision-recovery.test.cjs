const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const root = resolve(__dirname, '..');
const docker = args => exec('docker', args, { timeout: 90_000, windowsHide: true });

async function eventually(check, reason) {
  const end = Date.now() + 15_000;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail(reason);
}

async function fixturePort(t, role, image, port, args) {
  const name = 'astro-decision-' + role + '-' + randomUUID();
  await docker(['run', '-d', '--rm', '--name', name, '--label', 'codex.test=lead-decision-recovery',
    '-p', '127.0.0.1::' + port, ...args, image]);
  t.after(() => docker(['rm', '-f', name]));
  if (role === 'postgres') {
    await eventually(() => docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'decision_test'])
      .then(() => true, () => false), 'fixture PostgreSQL did not start');
  }
  const { stdout } = await docker(['port', name, port + '/tcp']);
  const bound = /^127[.]0[.]0[.]1:(\d+)$/.exec(stdout.trim());
  assert.ok(bound, role + ' must listen on loopback');
  return Number(bound[1]);
}

test('exhausted lead decisions recover through real PostgreSQL, Redis and an isolated HTTP handler', {
  timeout: 180_000,
  skip: process.env.LEAD_DECISION_RECOVERY !== '1' && 'Set LEAD_DECISION_RECOVERY=1 for the isolated Docker fixture',
}, async t => {
  const apiRequire = createRequire(require.resolve('../apps/api/package.json'));
  const { LeadDecisionService } = apiRequire('./dist/lead-decision.service.js');
  const { LeadDecisionController } = apiRequire('./dist/lead-decision.controller.js');
  const { PrismaService } = apiRequire('./dist/prisma.service.js');
  const { Queue, QueueEvents, Worker } = apiRequire('bullmq');
  let prisma, service, queue, events, worker, running, api;
  const previous = { DATABASE_URL: process.env.DATABASE_URL, REDIS_URL: process.env.REDIS_URL };
  const release = Promise.withResolvers();
  t.after(async () => {
    release.resolve();
    try {
      await worker?.close();
      await running;
      if (api?.listening) await new Promise(resolve => api.close(resolve));
      await Promise.all([service?.onModuleDestroy(), queue?.close(), events?.close(), prisma?.onModuleDestroy()]);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
  const pgPort = await fixturePort(t, 'postgres', 'postgres:18-alpine', 5432, ['--tmpfs', '/var/lib/postgresql',
    '-e', 'POSTGRES_DB=decision_test', '-e', 'POSTGRES_PASSWORD=decision-fixture-only']);
  const redisPort = await fixturePort(t, 'redis', 'redis:8.10.3-alpine', 6379, ['--tmpfs', '/data']);
  process.env.DATABASE_URL = 'postgresql://postgres:decision-fixture-only@127.0.0.1:' + pgPort + '/decision_test';
  process.env.REDIS_URL = 'redis://127.0.0.1:' + redisPort;
  await exec(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--config', 'prisma.config.ts'],
    { timeout: 60_000, cwd: root, windowsHide: true });

  prisma = new PrismaService();
  const external = t.mock.fn(() => { throw new Error('an external integration was unexpectedly invoked'); });
  service = new LeadDecisionService(prisma, { cleanPhone: external }, { check: external }, { enqueueTracked: external });
  const controller = new LeadDecisionController(service);
  const connection = { host: '127.0.0.1', port: redisPort, maxRetriesPerRequest: null };
  queue = new Queue('lead-decisions', { connection });
  events = new QueueEvents('lead-decisions', { connection });
  await Promise.all([queue.waitUntilReady(), events.waitUntilReady()]);
  const provider = await prisma.provider.create({ data: { name: 'Decision fixture', slug: 'fixture' } });
  const site = await prisma.site.create({ data: { name: 'Decision fixture', slug: 'fixture', providerId: provider.id } });
  const row = { phone: '79000000000', siteId: site.id, processingStatus: 'DECISION_PENDING', reasonRoute: 'NON_SALES' };
  const lead = await prisma.lead.create({ data: row });
  const jobId = 'lead-decision-' + lead.id + '-attempt-1';
  let available = false, refused = 0, accepted = 0;
  api = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/internal/lead-decisions/' + lead.id);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.deepEqual(body, { attemptNumber: 1 });
      if (!available) {
        refused++;
        res.writeHead(503).end('fixture API unavailable');
        return;
      }
      accepted++;
      await release.promise;
      res.end(JSON.stringify(await controller.process(lead.id, body)));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  worker = new Worker('lead-decisions', async job => {
    assert.equal(job.id, jobId);
    assert.equal(job.name, 'decide');
    const response = await fetch('http://127.0.0.1:' + api.address().port + '/internal/lead-decisions/' + job.data.leadId,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attemptNumber: job.data.attemptNumber }) });
    if (!response.ok) throw new Error('decision HTTP ' + response.status);
    return response.json();
  }, { connection, autorun: false });

  await service.enqueue(lead.id);
  const job = await queue.getJob(jobId);
  assert.deepEqual(job.data, { leadId: lead.id, attemptNumber: 1 });
  assert.equal(job.opts.attempts, 3);
  assert.deepEqual(job.opts.backoff, { type: 'fixed', delay: 60_000 });
  const exhausted = assert.rejects(job.waitUntilFinished(events, 20_000), /decision HTTP 503/);
  running = worker.run();
  for (let run = 1; run <= 2; run++) {
    // Promote the real delayed retry rather than sleeping through two backoff intervals.
    await eventually(async () => refused === run && await job.getState() === 'delayed', 'queue never delayed retry ' + run);
    await job.promote();
  }
  await exhausted;
  await worker.pause();
  const failed = await queue.getJob(jobId);
  assert.equal(failed.attemptsMade, 3);
  assert.equal(await failed.getState(), 'failed');
  assert.equal(refused, 3);
  assert.equal((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).processingStatus, 'DECISION_PENDING');
  assert.equal(await prisma.leadDecisionEvent.count({ where: { leadId: lead.id } }), 0);

  available = true;
  const sweeps = await Promise.all([controller.reconcile(), controller.reconcile()]);
  const state = await failed.getState();
  const waiting = await queue.getWaitingCount();
  t.diagnostic('3 HTTP 503; SQL=DECISION_PENDING; concurrent sweeps=' + JSON.stringify(sweeps)
    + '; Redis state=' + state + ', waiting=' + waiting);
  assert.equal(state, 'waiting', 'an exhausted job must return to the runnable queue');
  assert.equal(waiting, 1);
  assert.deepEqual(sweeps.map(s => s.reactivated).sort(), [0, 1]);
  assert.deepEqual(sweeps.map(s => s.existing).sort(), [0, 1]);
  assert.ok(sweeps.every(s => s.scanned === 1 && s.queued === s.reactivated && s.created === 0 && s.errors === 0));
  const resumed = await queue.getJob(jobId);
  assert.deepEqual(resumed.data, { leadId: lead.id, attemptNumber: 1 });
  assert.equal(resumed.attemptsMade, 0);
  assert.equal(resumed.attemptsStarted, 0);
  const finished = resumed.waitUntilFinished(events, 20_000);
  await worker.resume();
  try {
    await eventually(() => accepted === 1, 'recovered job did not reach the restored local API');
    assert.equal(await resumed.getState(), 'active');
    const active = await controller.reconcile();
    assert.deepEqual(active, { scanned: 1, queued: 0, created: 0, reactivated: 0, existing: 1, errors: 0 });
    assert.equal(await queue.getWaitingCount(), 0);
    assert.equal(await queue.getActiveCount(), 1);
    t.diagnostic('active sweep=' + JSON.stringify(active));
  } finally {
    release.resolve();
    await finished;
  }
  await worker.pause();
  assert.equal(accepted, 1);
  assert.equal(external.mock.callCount(), 0);
  const saved = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { decisionEvents: true } });
  assert.equal(saved.processingStatus, 'NON_SALES_NOT_SENT');
  assert.deepEqual(saved.decisionEvents.map(event => [event.type, event.outcome]), [['ROUTE_DECISION', 'NON_SALES_NOT_SENT']]);
  assert.equal((await controller.reconcile()).scanned, 0);
  t.diagnostic('successful internal HTTP=1, decision audit=1, external calls=0, SQL=NON_SALES_NOT_SENT');

  const ids = Array.from({ length: 105 }, (_, index) => 'pending-' + String(index).padStart(3, '0'));
  const createdAt = new Date();
  await prisma.lead.createMany({ data: ids.map(id => ({ ...row, id, createdAt })) });
  // Keep the first page eligible and its jobs waiting, as on a backlogged worker.
  const firstPageSweeps = await Promise.all([controller.reconcile(), controller.reconcile()]);
  assert.ok(firstPageSweeps.every(s => s.scanned === 100 && s.created === s.queued && s.reactivated === 0 && s.errors === 0));
  assert.equal(firstPageSweeps.reduce((total, s) => total + s.created, 0), 100);
  assert.equal(firstPageSweeps.reduce((total, s) => total + s.existing, 0), 100);
  const page2 = await controller.reconcile();
  assert.deepEqual(page2, { scanned: 5, queued: 5, created: 5, reactivated: 0, existing: 0, errors: 0 });
  assert.equal(await queue.getWaitingCount(), 105);
  assert.ok(await queue.getJob('lead-decision-pending-104-attempt-1'));
  assert.equal(external.mock.callCount(), 0);
  t.diagnostic('continuously eligible backlog=105; scanned in successive ticks=100,5; 105 distinct waiting jobs');
});
