const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const { PrismaService } = require('../apps/api/dist/prisma.service.js');
const { PublicLeadsController } = require('../apps/api/dist/public-leads.controller.js');
const { LEAD_CONSENT_VERSION } = require('../apps/api/dist/lead-consent.js');

const exec = promisify(execFile);
const request = { headers: {}, url: '/api/v1/leads' };
const database = 'lead_dedup_fixture';
const password = 'dedup-fixture-only';

async function waitFor(probe) {
  const deadline = Date.now() + 10_000;
  do {
    if (await probe()) return;
    await sleep(20);
  } while (Date.now() < deadline);
  throw new Error('Second lead request did not reach the transaction boundary');
}

async function makeScenario(prisma, providerId, slug, premise = {}) {
  const site = await prisma.site.create({ data: { providerId, name: slug, slug, status: 'PUBLISHED' } });
  const region = await prisma.region.create({ data: { siteId: site.id, name: 'Fixture region', slug: 'fixture-region' } });
  const city = await prisma.city.create({
    data: { siteId: site.id, regionId: region.id, name: 'Fixture city', slug: 'fixture-city', status: 'PUBLISHED' },
  });
  const address = 'Fixture city, Test street 1';
  const check = await prisma.addressCheck.create({ data: {
    siteId: site.id, cityId: city.id, address, objectType: 'apartment', status: 'AVAILABLE',
    response: {
      integration: 'tarifnik',
      suggestion: { value: address, unrestricted_value: address, data: { house: '1', ...premise } },
      providers: { 8: 'Fixture provider' }, targetProviderId: '8', hasAnyProvider: true, hasTargetProvider: true,
    },
  } });
  return { siteId: site.id, body: {
    siteSlug: site.slug, citySlug: city.slug, addressCheckId: check.id, reasonCode: 'new_connection',
    consentVersion: LEAD_CONSENT_VERSION, consentAccepted: true,
  } };
}

function leadController(prisma, jobs, notifications, beforeCommit) {
  return new PublicLeadsController(prisma, { enqueueTracked: async id => jobs.push(id) }, {
    create: async (tx, leadId) => {
      const row = await tx.leadNotification.create({ data: { leadId } });
      await beforeCommit?.();
      return row;
    },
    enqueueTracked: async id => notifications.push(id),
  });
}

function submit(controller, body, phone, submissionKey = randomUUID()) {
  return controller.create({ ...body, phone, submissionKey }, request);
}

async function submitConcurrently({ first, second, probe, firstInput, secondInput, rollback, whileWaiting, independent = false }) {
  const jobs = [];
  const notifications = [];
  let reached;
  const inserted = new Promise(resolve => { reached = resolve; });
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const a = leadController(first, jobs, notifications, async () => {
    reached();
    await hold;
    if (rollback) throw rollback;
  });
  const b = leadController(second, jobs, notifications);
  const aResult = submit(a, ...firstInput);
  let bResult;
  try {
    await Promise.race([inserted, aResult]);
    bResult = submit(b, ...secondInput);
    if (independent) {
      await bResult;
    } else {
      let completed = false;
      bResult.then(() => { completed = true; }, () => { completed = true; });
      await waitFor(async () => {
        assert.equal(completed, false, 'Second submission settled before waiting on a shared key');
        const [row] = await probe.$queryRaw`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory'
          ) AS waiting`;
        return row.waiting;
      });
      await whileWaiting?.(bResult);
    }
  } finally {
    release();
    await Promise.allSettled([aResult, bResult]);
  }
  return { jobs, notifications, results: await Promise.allSettled([aResult, bResult]), retry: () => submit(b, ...secondInput) };
}

test('concurrent lead submissions on PostgreSQL', {
  timeout: 120_000,
  skip: process.env.LEAD_DEDUP_POSTGRES !== '1' && 'Set LEAD_DEDUP_POSTGRES=1 to run the Docker PostgreSQL fixture',
}, async t => {
  const name = 'astro-lead-dedup-' + randomUUID().slice(0, 8);
  const before = { database: process.env.DATABASE_URL, provider: process.env.REBUILD_PROVIDER };
  const clients = [];
  const docker = (args, timeout = 20_000) => exec('docker', args, { timeout, windowsHide: true });
  await docker(['run', '--rm', '-d', '--name', name, '--label', 'codex.test=lead-dedup',
    '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=' + database, '-p', '127.0.0.1::5432', 'postgres:18-alpine'], 60_000);
  t.after(async () => {
    try {
      await Promise.all(clients.map(client => client.onModuleDestroy()));
    } finally {
      if (before.database === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = before.database;
      if (before.provider === undefined) delete process.env.REBUILD_PROVIDER;
      else process.env.REBUILD_PROVIDER = before.provider;
      await docker(['rm', '-f', name]);
    }
  });
  for (let attempt = 0; ; attempt++) {
    try {
      await docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', database]);
      break;
    } catch (error) {
      if (attempt === 39) throw error;
      await sleep(250);
    }
  }
  const { stdout } = await docker(['port', name, '5432/tcp']);
  const port = /^127[.]0[.]0[.]1:(\d+)$/.exec(stdout.trim())?.[1];
  assert.ok(port);
  process.env.DATABASE_URL = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/' + database;
  process.env.REBUILD_PROVIDER = 'fixture';
  await exec(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--config', 'prisma.config.ts'],
    { timeout: 60_000, windowsHide: true });
  const [first, second, probe] = [new PrismaService(), new PrismaService(), new PrismaService()];
  clients.push(first, second, probe);
  const provider = await probe.provider.create({ data: { name: 'Fixture provider', slug: 'dedup-provider' } });

  for (const [label, premise, phones, reason] of [
    ['phone', {}, ['+7 900 000 00 01', '8 900 000 00 01'], 'phone_24h'],
    ['premise', { flat: '17', flat_type: 'apt' }, ['+7 900 000 00 02', '+7 900 000 00 03'], 'address_24h'],
  ]) {
    await t.test(label, async () => {
      const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-' + label, premise);
      const { jobs, notifications, results: [firstResult, secondResult] } = await submitConcurrently({
        first, second, probe, firstInput: [body, phones[0]], secondInput: [body, phones[1]],
      });
      assert.equal(firstResult.status, 'fulfilled');
      assert.equal(secondResult.status, 'fulfilled');
      const [a, b] = [firstResult.value, secondResult.value];
      assert.notEqual(a.id, b.id);
      const newLead = await probe.lead.findUniqueOrThrow({ where: { id: a.id } });
      const duplicate = await probe.lead.findUniqueOrThrow({ where: { id: b.id }, include: { decisionEvents: true } });
      assert.equal(newLead.processingStatus, 'DECISION_PENDING');
      assert.equal(duplicate.processingStatus, 'DUPLICATE_SUPPRESSED');
      assert.equal(duplicate.duplicateOfId, a.id);
      assert.equal(duplicate.duplicateReason, reason);
      assert.equal(duplicate.decisionEvents[0].outcome, 'DUPLICATE_SUPPRESSED');
      assert.equal(await probe.leadNotification.count({ where: { lead: { siteId } } }), 2);
      assert.equal(notifications.length, 2);
      assert.deepEqual(jobs, [a.id]);
    });
  }

  await t.test('a consultation and a sales submission retain their independent routes and stable replay keys', async () => {
    const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-callback');
    const jobs = [];
    const notifications = [];
    const controller = leadController(first, jobs, notifications);
    const callback = { siteSlug: body.siteSlug, reasonCode: 'callback_consultation', consentVersion: body.consentVersion, consentAccepted: true };
    const phone = '79000000018';
    const consultation = await submit(controller, callback, phone);
    const saleKey = randomUUID();
    const saleBody = { ...body, reasonCode: undefined };
    const sale = await submit(controller, saleBody, phone, saleKey);
    assert.deepEqual(await submit(controller, saleBody, phone, saleKey), sale);
    const load = id => probe.lead.findUniqueOrThrow({ where: { id } });
    assert.equal((await load(consultation.id)).processingStatus, 'MANUAL_CHECK');
    const salesRow = await load(sale.id);
    assert.equal(salesRow.processingStatus, 'DECISION_PENDING');
    assert.equal(salesRow.duplicateOfId, null);
    assert.equal(salesRow.reasonCode, null);

    await probe.lead.update({ where: { id: consultation.id }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    const nextCallback = await load((await submit(controller, callback, phone)).id);
    assert.equal(nextCallback.processingStatus, 'MANUAL_CHECK');
    assert.equal(nextCallback.duplicateOfId, sale.id);
    const originalCheck = await probe.addressCheck.findUniqueOrThrow({ where: { id: body.addressCheckId } });
    const address = 'Fixture city, Other street 2';
    const otherCheck = await probe.addressCheck.create({ data: {
      siteId, cityId: originalCheck.cityId, objectType: 'apartment', status: 'AVAILABLE', address,
      response: { ...originalCheck.response, suggestion: { value: address, unrestricted_value: address, data: { house: '2' } } },
    } });
    const secondSale = await load((await submit(controller, { ...body, addressCheckId: otherCheck.id }, phone)).id);
    assert.equal(secondSale.processingStatus, 'DUPLICATE_SUPPRESSED');
    assert.equal(secondSale.duplicateOfId, sale.id);
    assert.equal(secondSale.duplicateReason, 'phone_24h');
    assert.deepEqual(jobs, [sale.id]);
    assert.equal(notifications.length, 4);
    assert.equal(await probe.leadNotification.count({ where: { lead: { siteId } } }), 4);
  });

  await t.test('same submission key and replay return one lead and outbox', async () => {
    const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-replay');
    const key = randomUUID();
    const input = [body, '+7 900 000 00 04', key];
    const { jobs, notifications, results: [a, b], retry } = await submitConcurrently({
      first, second, probe, firstInput: input, secondInput: input,
    });
    assert.equal(a.status, 'fulfilled');
    assert.deepEqual(b, a);
    assert.deepEqual(await retry(), a.value);
    await assert.rejects(submit(leadController(second, jobs, notifications), { ...body, comment: 'Changed' }, input[1], key),
      { message: 'Ключ отправки уже использован для другой заявки' });
    assert.equal(await probe.lead.count({ where: { siteId } }), 1);
    assert.equal(await probe.leadNotification.count({ where: { lead: { siteId } } }), 1);
    assert.deepEqual(jobs, [a.value.id]);
    assert.equal(notifications.length, 1);
  });

  await t.test('independent keys on one site can commit while another lead is uncommitted', async () => {
    const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-independent');
    const { jobs, notifications, results } = await submitConcurrently({
      first, second, probe, firstInput: [body, '+7 900 000 00 05'],
      secondInput: [body, '+7 900 000 00 06'], independent: true,
    });
    assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled']);
    assert.equal(await probe.lead.count({ where: { siteId, processingStatus: 'DECISION_PENDING' } }), 2);
    assert.equal(jobs.length, 2);
    assert.equal(notifications.length, 2);
  });

  await t.test('rollback releases the keys without creating a lead or outbox', async () => {
    const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-rollback');
    const rollback = new Error('simulated rollback after outbox insert');
    const phone = '+7 900 000 00 07';
    const { jobs, notifications, results: [a, b] } = await submitConcurrently({
      first, second, probe, firstInput: [body, phone], secondInput: [body, phone], rollback,
    });
    assert.deepEqual(a, { status: 'rejected', reason: rollback });
    assert.equal(b.status, 'fulfilled');
    assert.equal(await probe.lead.count({ where: { siteId, processingStatus: 'DECISION_PENDING' } }), 1);
    assert.equal(await probe.leadNotification.count({ where: { lead: { siteId } } }), 1);
    assert.deepEqual(jobs, [b.value.id]);
    assert.equal(notifications.length, 1);
  });

  await t.test('lock timeout returns 503 and the same key can be retried', async () => {
    const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-timeout');
    const phone = '+7 900 000 00 08';
    const secondKey = randomUUID();
    const start = performance.now();
    const { jobs, notifications, results: [a, b], retry } = await submitConcurrently({
      first, second, probe, firstInput: [body, phone], secondInput: [body, phone, secondKey],
      whileWaiting: async pending => {
        await assert.rejects(pending, error => error.getStatus?.() === 503);
        assert.equal(await probe.lead.count({ where: { siteId } }), 0);
        assert.equal(await probe.leadNotification.count({ where: { lead: { siteId } } }), 0);
      },
    });
    t.diagnostic('Contended request with 2 s lock budget: ' + Math.round(performance.now() - start) + ' ms');
    assert.equal(a.status, 'fulfilled');
    assert.equal(b.status, 'rejected');
    assert.equal(await probe.lead.count({ where: { siteId } }), 1);
    const result = await retry();
    const saved = await probe.lead.findUniqueOrThrow({ where: { submissionKey: secondKey } });
    assert.equal(saved.id, result.id);
    assert.equal(saved.processingStatus, 'DUPLICATE_SUPPRESSED');
    assert.equal(saved.duplicateOfId, a.value.id);
    assert.equal(await probe.leadNotification.count({ where: { lead: { siteId } } }), 2);
    assert.deepEqual(jobs, [a.value.id]);
    assert.equal(notifications.length, 2);
  });

  await t.test('submissions over a window with 10,000 fixture leads', async t => {
    const { siteId, body } = await makeScenario(probe, provider.id, 'dedup-volume', { flat: '17' });
    await probe.$executeRaw`
      INSERT INTO "Lead" ("id", "siteId", "phone", "address", "apiResult", "updatedAt")
      SELECT 'volume-' || i, ${siteId}, '7901' || lpad(i::text, 7, '0'),
        'Fixture city, Other street ' || i, jsonb_build_object('fixture', repeat(md5(i::text), 200)), now()
      FROM generate_series(1, 10000) AS i`;
    const jobs = [];
    const notifications = [];
    const controller = leadController(first, jobs, notifications);
    const timings = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      await submit(controller, body, '7902000000' + i);
      if (i > 0) timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    t.diagnostic('10,000 recent fixture leads, full submission, warm n=9: p50 '
      + timings[4].toFixed(1) + ' ms, p95 ' + timings[8].toFixed(1) + ' ms');
    assert.equal(jobs.length, 1);
    assert.equal(notifications.length, 10);
    assert.equal(await probe.lead.count({ where: { siteId, processingStatus: 'DUPLICATE_SUPPRESSED' } }), 9);
  });

});
