const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

test('0094 preserves historical leads and purge detaches newer duplicates on PostgreSQL', {
  skip: process.env.LEAD_INTAKE_POSTGRES !== '1' && 'Set LEAD_INTAKE_POSTGRES=1 for the isolated migration test',
  timeout: 180000,
}, async t => {
  const name = 'astro-intake-' + randomUUID();
  const docker = (args, input) => execFileSync('docker', args, {
    encoding: 'utf8', windowsHide: true, input, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  }).trim();
  const password = randomUUID();
  docker(['run', '--rm', '-d', '--name', name, '--tmpfs', '/var/lib/postgresql',
    '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=history', '-p', '127.0.0.1::5432', 'postgres:18.7-alpine']);
  t.after(() => docker(['rm', '-f', name]));
  for (let attempt = 0; ; attempt++) {
    try { docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'history']); break; }
    catch (error) { if (attempt >= 45) throw error; await delay(500); }
  }
  const port = docker(['port', name, '5432/tcp']).match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port);
  const sql = (db, input) => docker(['exec', '-i', name, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db], input);
  const root = join(__dirname, '../prisma/migrations');
  const load = dir => readFileSync(join(root, dir, 'migration.sql'), 'utf8').replace(/^\uFEFF/, '');
  const earlier = readdirSync(root).filter(dir => /^\d{4}_/.test(dir) && dir < '0094').sort();
  const migration = load('0094_lead_intake_context');
  sql('history', earlier.map(load).join('\n'));
  sql('postgres', 'CREATE DATABASE clean TEMPLATE history;');
  sql('clean', migration);
  assert.equal(sql('clean', 'SELECT count(*) FROM "Lead"'), '0');
  sql('history', `
    INSERT INTO "Provider" (id,name,slug,"updatedAt") VALUES ('p','Fixture','fixture',now());
    INSERT INTO "Site" (id,"providerId",name,slug,"updatedAt") VALUES ('s','p','Fixture','fixture',now());
    INSERT INTO "Region" (id,"siteId",name,slug) VALUES ('r','s','Fixture','fixture');
    INSERT INTO "City" (id,"siteId","regionId",name,slug) VALUES ('c','s','r','Fixture','fixture');
    INSERT INTO "AddressCheck" (id,"siteId","cityId",address,status,"createdAt")
      VALUES ('check','s','c','Fixture','AVAILABLE','2026-10-01');
    INSERT INTO "Lead" (id,"siteId",phone,"processingStatus","createdAt","updatedAt")
      VALUES ('a','s','79000000000','MANUAL_CHECK','2026-10-01',now()),
             ('b','s','79000000000','DELIVERED','2026-10-01',now()),
             ('c','s','79000000000','DUPLICATE_SUPPRESSED','2026-12-15',now()),
             ('d','s','79000000000','DELIVERY_API_OUTCOME_UNKNOWN','2026-12-15',now());
    UPDATE "Lead" SET "reasonCode"='callback_consultation', comment=repeat('x', 1000) WHERE id='a';
    UPDATE "Lead" SET "addressCheckId"='check',"externalLeadId"='verified' WHERE id='b';
    UPDATE "Lead" SET "duplicateOfId"='b' WHERE id='c';
    INSERT INTO "LeadDecisionEvent" (id,"leadId",type,outcome) VALUES ('event','b','test','accepted');
  `);
  const readLegacy = 'SELECT id,"processingStatus","externalLeadId","duplicateOfId",comment FROM "Lead" ORDER BY id';
  const before = sql('history', readLegacy);
  sql('history', migration);
  assert.equal(sql('history', readLegacy), before);
  const prior = process.env;
  t.after(() => { process.env = prior; });
  process.env = { ...prior, DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/history`,
    PII_RETENTION_DAYS: '30', PII_RETENTION_BATCH_SIZE: '50' };
  const { PrismaService } = require('../apps/api/dist/prisma.service.js');
  const { PiiRetentionService } = require('../apps/api/dist/pii-retention.service.js');
  const db = new PrismaService();
  try {
    const records = await db.lead.findMany({ orderBy: { id: 'asc' } });
    assert.equal(records.length, 4);
    assert.equal(records[0].comment.length, 1000);
    assert.ok(records.every(row => row.intakeType == null && row.interestSnapshot == null && row.deliveryDueAt == null));
    assert.equal(await db.leadNotification.count(), 0);
    assert.equal(await db.leadDeliveryAttempt.count(), 0);
    await db.lead.update({ where: { id: 'b' }, data: { interestSnapshot: { modelName: 'Fixture' } } });
    const result = await new PiiRetentionService(db).purge(new Date('2026-12-16T08:00:00Z'));
    assert.equal(result.deleted.leads, 2);
    assert.equal(result.deleted.addressChecks, 1);
    assert.equal(result.detachedDuplicates, 1);
    assert.equal(await db.leadDecisionEvent.count(), 0);
    assert.equal((await db.lead.findUnique({ where: { id: 'c' } })).duplicateOfId, null);
    const { intakeCases } = require('./helpers/lead-intake-cases.cjs');
    const { PublicLeadsController } = require('../apps/api/dist/public-leads.controller.js');
    const { AddressChecksController } = require('../apps/api/dist/address-checks.controller.js');
    const item = intakeCases().find(value => value.type === 'callback');
    await db.site.update({ where: { id: 's' }, data: { status: 'PUBLISHED', slug: 'domru-site' } });
    await db.region.update({ where: { id: 'r' }, data: { name: 'Татарстан' } });
    await db.city.update({ where: { id: 'c' }, data: { name: 'Казань', slug: 'kazan', status: 'PUBLISHED' } });
    process.env.TARIFNIK_TARGET_PROVIDER_ID = '8';
    process.env.LEAD_INTAKE_V2 = 'true';
    process.env.REBUILD_PROVIDER = 'test';
    const addressSession = randomUUID();
    const checks = new AddressChecksController({ check: async () => ({ status: 'AVAILABLE',
      providerResponse: item.check.response }) }, db, { clean: async () => item.check.response.suggestion });
    const check = await checks.check({ address: item.check.address, suggestion: item.check.response.suggestion, addressSession });
    const controller = new PublicLeadsController(db, { enqueueTracked: assert.fail }, { create: assert.fail });
    const body = { ...item.input, addressSession, addressProof: check.addressProof, addressCheckId: check.checkId };
    const [one, two] = await Promise.all([controller.create(body, {}), controller.create(body, {})]);
    assert.equal(one.id, two.id);
    assert.equal(await db.lead.count({ where: { submissionKey: body.submissionKey } }), 1);
    assert.equal(await db.leadDecisionEvent.count({ where: { leadId: one.id } }), 1);
    const inserted = await db.lead.findUniqueOrThrow({ where: { id: one.id } });
    assert.equal(inserted.intakeType, 'callback');
    assert.equal(inserted.comment, item.input.comment);
    assert.equal(inserted.cityId, 'c');
    assert.equal(inserted.processingStatus, 'DECISION_PENDING');
    assert.equal(await db.leadNotification.count(), 0);
    assert.equal(await db.leadDeliveryAttempt.count(), 0);
  } finally { await db.onModuleDestroy(); }
});
