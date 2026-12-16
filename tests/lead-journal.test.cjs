const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { journalPeriod, readLeadJournal } = require('../apps/api/dist/lead-journal.js');
const { exportLeadJournal } = require('../apps/api/dist/lead-journal-export.js');
const { unzipSync, strFromU8 } = require('../apps/api/node_modules/fflate');
const { PrismaService } = require('../apps/api/dist/prisma.service.js');
const { CrmLeadsController } = require('../apps/api/dist/crm-leads.controller.js');
const { LeadDecisionService } = require('../apps/api/dist/lead-decision.service.js');
const { LeadDeliveryService } = require('../apps/api/dist/lead-delivery.service.js');

test('DR numbers expand beyond four digits and cannot be mistaken for phone fragments', () => {
  const { numberFromQuery, leadReference } = require('../apps/api/dist/lead-reference.js');
  assert.equal(leadReference(1), 'DR-0001');
  assert.equal(leadReference(10000), 'DR-10000');
  for (const q of ['DR-0159','dr0159','0159','159']) assert.equal(numberFromQuery(q),159);
  for (const q of ['+7 999 123-45-67', '89991234567', '9991234567','ул. Кирова, 1','abc159']) {
    assert.equal(numberFromQuery(q), null);
  }
  for (const q of ['DR-0', 'DR-9999999999999']) assert.equal(numberFromQuery(q),0);
});

test('journal uses inclusive Moscow calendar dates and rejects invalid intervals', () => {
  const { start, end } = journalPeriod('2026-12-09', '2026-12-09');
  assert.equal(start.toISOString(), '2026-12-08T21:00:00.000Z');
  assert.equal(end.toISOString(), '2026-12-09T21:00:00.000Z');
  for (const [a, b] of [
    ['2026-02-29', '2026-03-01'],
    ['2026-12-10', '2026-12-09'],
    ['2026-12-09', undefined],
  ])
    assert.throws(() => journalPeriod(a, b));
});

async function journalDatabase(t) {
  if (process.env.JOURNAL_TEST_DATABASE_URL) return process.env.JOURNAL_TEST_DATABASE_URL;
  const name = 'astro-journal-' + randomUUID();
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 90000 });
  const container = docker('run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_PASSWORD=fixture', '-e', 'POSTGRES_DB=journal', 'postgres:18.7-alpine').trim();
  t.after(() => docker('rm', '-f', container));
  const port = docker('port', container, '5432/tcp').trim().match(/:(\d+)$/)[1];
  const url = `postgresql://postgres:fixture@127.0.0.1:${port}/journal`;
  for (let attempt = 0; attempt < 120; attempt++) {
    // TCP readiness excludes the temporary socket-only initialization server.
    try {
      docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'journal');
      break;
    } catch (error) {
      if (attempt === 119) throw error;
      await delay(500);
    }
  }
  execFileSync(process.execPath, [require.resolve('../apps/api/node_modules/prisma/build/index.js'),
    'migrate', 'deploy', '--config', 'prisma.config.ts'], {
    env: { ...process.env, DATABASE_URL: url }, windowsHide: true, timeout: 120000,
  });
  return url;
}

test('journal and manual commands share one versioned workflow on PostgreSQL', { timeout: 240000 }, async (t) => {
  process.env.DATABASE_URL = await journalDatabase(t);
  await t.test('compare, check and decide on duplicates', async (t) => {
    delete process.env.REDIS_URL;
    const db = new PrismaService();

    const provider = await db.provider.create({ data: { name: 'Fixture', slug: 'journal-' + Date.now() } });
    const site = await db.site.create({ data: { name: 'Fixture', slug: 'domru-site', providerId: provider.id } });
    t.after(async () => {
      // Only delete rows that belong to this test's newly created site.
      await db.lead.deleteMany({ where: { siteId: site.id, duplicateOfId: { not: null } } });
      await db.lead.deleteMany({ where: { siteId: site.id } });
      await db.addressCheck.deleteMany({ where: { siteId: site.id } });
      await db.city.deleteMany({ where: { siteId: site.id } });
      await db.region.deleteMany({ where: { siteId: site.id } });
      await db.site.delete({ where: { id: site.id } });
      await db.provider.delete({ where: { id: provider.id } });
      await db.onModuleDestroy();
    });
    const region = await db.region.create({ data: { name: 'Fixture', slug: 'region', siteId: site.id } });
    const city = await db.city.create({ data: { regionId: region.id, siteId: site.id, name: 'Казань', slug: 'city' } });
    const coverage = {
      integration: 'tarifnik',
      suggestion: { value: 'Дом 1', unrestricted_value: 'Дом 1', data: { house: '1', city: 'Казань' } },
      targetProviderId: '8',
      providers: { 8: 'Дом.ру' },
      hasTargetProvider: true,
      hasAnyProvider: true,
    };
    const check = await db.addressCheck.create({
      data: { siteId: site.id, cityId: city.id, address: 'Дом 1', status: 'AVAILABLE', response: coverage },
    });
    const base = {
      siteId: site.id,
      cityId: city.id,
      addressCheckId: check.id,
      phone: '79000000042',
      address: 'Дом 1',
      reasonRoute: 'SALES',
      createdAt: new Date('2026-12-08T21:00:00Z'),
    };
    const parent = await db.lead.create({
      data: { ...base, processingStatus: 'DELIVERED', externalLeadId: 'TEST-1', externalStatus: 'created_duplicate' },
    });
    const makeDuplicate = () =>
      db.lead.create({
        data: {
          ...base,
          processingStatus: 'DUPLICATE_SUPPRESSED',
          duplicateReason: 'address_24h',
          duplicateOfId: parent.id,
          phoneCheckStatus: 'SKIPPED',
        },
      });
    const child = await makeDuplicate(),
      second = await makeDuplicate();
    await db.lead.create({ data: { ...base, createdAt: new Date('2026-12-09T21:00:00Z') } });
    const transport = new LeadDeliveryService(db, {});
    const jobs = [];
    transport.enqueue = async (...args) => {
      jobs.push(args);
    };
    const decisions = new LeadDecisionService(
      db,
      { cleanPhone: async () => ({ kind: 'FINAL', qc: 0, normalizedPhone: base.phone }) },
      { check: async () => ({ status: 'NOT_FOUND', active: false, response: { contacts: [] } }) },
      transport,
    );
    decisions.enqueue = async () => {};
    const crm = new CrmLeadsController(db, transport, {}, {}, decisions);
    const admin = { user: { id: 'fixture-owner' } };
    const period = { from: '2026-12-09', to: '2026-12-09' };
    const list = (q) => readLeadJournal(db, { ...period, ...q });
    const version = async (id) => ({
      expectedUpdatedAt: (await db.lead.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString(),
    });
    const before = await list({ outcomeReason: 'duplicate_address', limit: 1 });
    assert.ok(parent.number > 0);
    const ref = 'DR-' + String(parent.number).padStart(4,'0');
    for (const q of [ref,ref.replace('-',''),ref.slice(3),String(parent.number)]) {
      const match = await list({q});
      assert.equal(match.pageInfo.total, 1);
      assert.equal(match.items[0].reference, ref);
      assert.equal(match.items[0].id, parent.id);
    }
    assert.equal(before.pageInfo.total, 2);
    assert.equal(before.periodSummary.received, 3);
    assert.equal(before.periodSummary.byReason.created_duplicate, 1);
    const next = await list({ outcomeReason: 'duplicate_address', limit: 1, cursor: before.pageInfo.nextCursor });
    assert.notEqual(before.items[0].id, next.items[0].id);
    assert.equal(next.pageInfo.hasNextPage, false);
    assert.equal((await list({ q: '8 (900) 000-00-42' })).pageInfo.total, 3);
    assert.equal((await list({ q: 'TEST-1' })).pageInfo.total, 1);
    assert.equal((await list({ q: 'nothing' })).periodSummary.received, 3);
    for (const row of [child, second]) {
      const body = await version(row.id);
      await assert.rejects(crm.recheckDuplicate(row.id, body, admin), /основание/);
      await crm.recheckDuplicate(row.id, { ...body, reason: 'Разные обращения' }, admin);
      await assert.rejects(crm.recheckDuplicate(row.id, body, admin), (e) => e.getStatus() === 409);
      assert.equal((await decisions.process(row.id, 1)).status, 'AWAITING_MANUAL_SEND');
      assert.equal((await transport.process(row.id, 1)).skipped, true);
    }
    const detail = await crm.journalDetail(child.id);
    assert.equal(detail.actions.canSend, true);
    assert.equal(detail.actions.canResolve, true);
    assert.equal(detail.sourceLead.reference, ref);
    assert.equal(detail.reference, 'DR-' + String(child.number).padStart(4,'0'));
    assert.equal(detail.sourceLead.externalLeadId, 'TEST-1');
    assert.equal(detail.sourceLead.delivery,'accepted');
    assert.equal(detail.delivery,'not_sent');
    assert.equal(detail.subscriberCheck.status, 'NOT_FOUND');
    await db.lead.update({ where: { id: parent.id }, data: { contractResult: {
      status: 'ACTIVE', active: true, response: { contacts: [
        { agreementId: 12345678, address: 'Дом **' }, { agreementId: 12345678, address: 'Дом **' }
      ] }
    } } });
    const contract = (await crm.journalDetail(parent.id)).subscriberCheck;
    assert.equal(contract.status, 'ACTIVE');
    assert.equal(contract.contactCount, 2);
    assert.deepEqual(contract.contracts, [{ maskedId: '••••5678', addresses: ['Дом **'] }]);
    assert.equal(JSON.stringify(contract).includes('12345678'), false);
    assert.equal(jobs.length, 0);
    assert.equal((await transport.reconcileDue()).scanned, 0);
    assert.equal((await list({ outcome: 'review', outcomeReason: 'awaiting_send' })).pageInfo.total, 2);
    const body = await version(child.id);
    const [closed, repeated] = await Promise.allSettled([
      crm.resolveReview(child.id, { ...body, reason: 'Подтверждён дубль' }, admin),
      crm.resolveReview(child.id, { ...body, reason: 'Подтверждён дубль' }, admin),
    ]);
    assert.deepEqual([closed.status, repeated.status].sort(), ['fulfilled', 'rejected']);
    const resolved = (await list({ outcome: 'resolved' })).items[0];
    assert.equal(resolved.id,child.id);
    assert.equal(resolved.checkResult,'passed');
    assert.equal(resolved.stage,'delivery');
    assert.equal(resolved.delivery,'not_sent');
    await assert.rejects(crm.sendDuplicate(child.id, await version(child.id), admin), (e) => e.getStatus() === 409);
    await db.lead.update({ where: { id: child.id }, data: { phoneCheckStatus: 'PASSED', contractResult: { status: 'NOT_FOUND', active: false, response: { contacts: [], trace: 'repeat' } } } });
    assert.equal((await list({ outcome: 'resolved' })).pageInfo.total, 1);
    await db.lead.update({ where: { id: child.id }, data: { processingStatus: 'MANUAL_CHECK_API' } });
    assert.equal((await list({ outcome: 'resolved' })).pageInfo.total, 0);
    const send = await version(second.id);
    await crm.sendDuplicate(second.id, send, admin);
    await assert.rejects(crm.sendDuplicate(second.id, send, admin), (e) => e.getStatus() === 409);
    assert.equal(jobs.length, 1);
    assert.equal((await transport.reconcileDue()).scanned, 1);
    const calls = [];
    process.env.TARIFNIK_API_URL = 'https://tarifnik.invalid/fixture';
    process.env.TARIFNIK_API_KEY = 'fixture';
    process.env.TARIFNIK_UTM_CAMPAIGN = 'fixture';
    process.env.TARIFNIK_TARGET_PROVIDER_ID = '8';
    t.mock.method(global, 'fetch', async (...args) => {
      calls.push(args);
      return new Response(JSON.stringify({ result: 'created', appeal_id: 'TEST-2' }), { status: 200 });
    });
    await transport.process(second.id, 1);
    await transport.process(second.id, 1);
    assert.equal(calls.length, 1);
    const accepted = await list({ outcome: 'accepted' });
    assert.equal(accepted.pageInfo.total, 2);
    assert.ok(accepted.items.find((row) => row.id === second.id).deliveryConfirmedAt);
    await db.lead.createMany({
      data: Array.from({ length: 505 }, (_, i) => ({
        ...base,
        source: '=TEXT(1)',
        processingStatus: 'DUPLICATE_SUPPRESSED',
        duplicateReason: 'phone_24h',
        duplicateOfId: parent.id,
        phone: '79900000' + String(i).padStart(3, '0'),
      })),
    });
    const archive = unzipSync(await exportLeadJournal(db, { ...period, outcomeReason: 'duplicate_phone', limit: 1 }));
    const sheet = strFromU8(archive['xl/worksheets/sheet1.xml']);
    assert.equal((sheet.match(/<row /g) || []).length, 506);
    assert.match(sheet, /DR-\d{4,}/);
    assert.match(sheet,/Канал решения/);
    assert.match(sheet,/Тип обращения/);
    assert.match(sheet, /t="inlineStr"><is><t xml:space="preserve">=TEXT\(1\)/);
    assert.match(strFromU8(archive['xl/worksheets/sheet2.xml']), /Выгружено заявок/);
    const third = await makeDuplicate();
    await db.lead.update({ where: { id: parent.id }, data: { processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN' } });
    await assert.rejects(
      crm.recheckDuplicate(third.id, { ...(await version(third.id)), reason: 'Сравнить' }, admin),
      /сверьте/,
    );
    assert.equal((await crm.journalDetail(third.id)).actions.canRecheck, false);
    // One example per processing status, including historical records without a receipt.
    const expected = {
      AWAITING_MANUAL_SEND: 'awaiting_send', DECISION_PENDING: 'checking', DECISION_RUNNING: 'checking',
      PHONE_CHECK_RETRY: 'checking', PHONE_CHECK_FAILED: 'phone_error', PHONE_INVALID_NOT_SENT: 'invalid_phone',
      PENDING: 'missing_delivery', DELIVERED: 'unknown_delivery', DUPLICATE_SUPPRESSED: 'duplicate_unknown',
      NON_SALES_NOT_SENT: 'non_sales', ACTIVE_SUBSCRIBER_NOT_SENT: 'subscriber',
      PROVIDER_NOT_AVAILABLE_NOT_SENT: 'no_coverage', NO_PROVIDERS_NOT_SENT: 'no_coverage',
      MANUAL_CHECK: 'manual', ADDRESS_CLARIFICATION: 'address', MANUAL_CHECK_API: 'subscriber_error',
      DELIVERY_QUEUE_ERROR: 'missing_delivery', DELIVERY_ERROR_EMAIL_SENT: 'unknown_delivery',
      DELIVERY_ERROR_EMAIL_FAILED: 'unknown_delivery', DELIVERY_API_OUTCOME_UNKNOWN: 'unknown_delivery',
      DELIVERY_EMAIL_OUTCOME_UNKNOWN: 'unknown_delivery',
    };
    assert.deepEqual(Object.keys(expected).sort(), Object.keys(require('../apps/api/generated').LeadProcessingStatus).sort());
    const createdAt = new Date('2026-12-11T12:00:00Z');
    await db.lead.createMany({ data: Object.keys(expected).map((processingStatus) =>
      ({ ...base, processingStatus, createdAt, updatedAt: createdAt })) });
    const sample = { from: '2026-12-11', to: '2026-12-11', limit: 100 };
    const asOf = new Date('2026-12-12T12:00:00Z');
    const all = await readLeadJournal(db, sample, asOf);
    assert.deepEqual(Object.fromEntries(all.items.map((row) => [row.processingStatus, row.outcomeReason])), expected);
    const ascending = await readLeadJournal(db, { ...sample, sort: 'asc' }, asOf);
    assert.deepEqual(ascending.items.map((r) => r.id), all.items.map((r) => r.id).reverse());

    await crm.resolveReview(child.id, { ...(await version(child.id)), reason: 'Учтено вручную' }, admin);
    await db.lead.update({ where: { id: child.id }, data: {
      processingStatus: 'DELIVERED', externalStatus: 'operator_verified', externalLeadId: 'LATE',
      deliveryConfirmedAt: new Date(),
    } });
    assert.equal((await list({ outcome: 'accepted', q: 'LATE' })).items[0].id, child.id);
    assert.equal((await list({ outcome: 'resolved', q: child.id })).pageInfo.total, 0);
    assert.equal(await db.leadDeliveryAttempt.count({ where: { leadId: child.id } }), 0);
  });
});
