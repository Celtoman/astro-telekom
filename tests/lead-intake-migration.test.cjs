const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

test(
  '0094–0099 preserve historical leads and purge detaches newer duplicates on PostgreSQL',
  {
    skip: process.env.LEAD_INTAKE_POSTGRES !== '1' && 'Set LEAD_INTAKE_POSTGRES=1 for the isolated migration test',
    timeout: 180000,
  },
  async (t) => {
    const name = 'astro-intake-' + randomUUID();
    const docker = (args, input) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        windowsHide: true,
        input,
        timeout: 90000,
        maxBuffer: 8 * 1024 * 1024,
      }).trim();
    const password = randomUUID();
    docker([
      'run',
      '--rm',
      '-d',
      '--name',
      name,
      '--tmpfs',
      '/var/lib/postgresql',
      '-e',
      'POSTGRES_PASSWORD=' + password,
      '-e',
      'POSTGRES_DB=history',
      '-p',
      '127.0.0.1::5432',
      'postgres:18.7-alpine',
    ]);
    t.after(() => docker(['rm', '-f', name]));
    for (let attempt = 0; ; attempt++) {
      try {
        docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'history']);
        break;
      } catch (error) {
        if (attempt >= 45) throw error;
        await delay(500);
      }
    }
    const port = docker(['port', name, '5432/tcp']).match(/^127\.0\.0\.1:(\d+)$/)?.[1];
    assert.ok(port);
    const sql = (db, input) =>
      docker(['exec', '-i', name, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db], input);
    const root = join(__dirname, '../prisma/migrations');
    const load = (dir) => readFileSync(join(root, dir, 'migration.sql'), 'utf8').replace(/^\uFEFF/, '');
    const earlier = readdirSync(root)
      .filter((dir) => /^\d{4}_/.test(dir) && dir < '0094')
      .sort();
    const migration = load('0094_lead_intake_context') + '\n' + load('0095_lead_groups_and_review') + '\n' + load('0096_lead_number') + '\n' + load('0097_lead_retention') + '\n' + load('0098_integration_monitor') + '\n' + load('0099_telegram_cards');
    sql('history', earlier.map(load).join('\n'));
    sql('postgres', 'CREATE DATABASE clean TEMPLATE history;');
    sql('clean', migration);
    assert.equal(sql('clean', 'SELECT count(*) FROM "Lead"'), '0');
    sql(
      'history',
      `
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
  `,
    );
    const readLegacy = 'SELECT id,"processingStatus","externalLeadId","duplicateOfId",comment FROM "Lead" ORDER BY id';
    const before = sql('history', readLegacy);
    sql('history', migration);
    assert.equal(sql('history', readLegacy), before);
    assert.equal(sql('history', 'SELECT string_agg(id || number,\',\' ORDER BY number) FROM "Lead"'), 'a1,b2,c3,d4');
    assert.equal(sql('clean', `SELECT nextval('"Lead_number_seq"')`), '1');
    assert.equal(sql('history', `SELECT nextval('"Lead_number_seq"')`), '5');
    const prior = process.env;
    t.after(() => {
      process.env = prior;
    });
    process.env = {
      ...prior, NODE_ENV:'test',
      DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/history`,
      PII_RETENTION_DAYS: '366',
      PII_RETENTION_BATCH_SIZE: '50',
    };
    const { PrismaService } = require('../apps/api/dist/prisma.service.js');
    const { PiiRetentionService } = require('../apps/api/dist/pii-retention.service.js');
    const db = new PrismaService();
    try {
      const records = await db.lead.findMany({ orderBy: { id: 'asc' } });
      assert.equal(records.length, 4);
      assert.equal(records[0].comment.length, 1000);
      assert.ok(
        records.every((row) => row.intakeType == null && row.interestSnapshot == null && row.deliveryDueAt == null),
      );
      assert.equal(await db.leadNotification.count(), 0);
      assert.equal(await db.leadDeliveryAttempt.count(), 0);
      await db.lead.update({ where: { id: 'b' }, data: { interestSnapshot: { modelName: 'Fixture' } } });
      const retention = new PiiRetentionService(db);
      assert.equal((await retention.purge(new Date('2027-10-01T23:59:59Z'))).deleted.leads, 0);
      const result = await retention.purge(new Date('2027-10-02T00:00:00Z'));
      const totals = await db.$queryRaw`SELECT * FROM "LeadCalendarTotals" WHERE grain='year' AND "siteId"='s'`;
      assert.equal(totals.length,1);
      assert.equal(totals[0].received,4);
      assert.equal(totals[0].phones,1);
      const periods = await db.leadArchivePeriod.findMany();
      assert.equal(periods.length,5);
      assert.equal(periods.find(p=>p.grain==='day').phones,1);
      assert.equal(periods.find(p=>p.grain==='year').phones,0);
      assert.doesNotMatch(JSON.stringify(periods),/79000000000|verified|Fixture/);
      assert.equal((await retention.purge(new Date('2027-10-02T00:00:01Z'))).deleted.leads,0);
      assert.ok(await db.leadRetentionState.findUnique({where:{siteId:'s'}}));
      assert.equal(result.deleted.leads, 2);
      assert.equal(result.deleted.addressChecks, 1);
      await db.leadArchivePeriod.updateMany({where:{grain:'day'},data:{received:998}});
      await retention.purge(new Date('2027-10-02T00:01:00Z'));
      assert.equal((await db.leadArchivePeriod.findFirst({where:{grain:'day'}})).received,2);
      assert.equal(await db.leadRetentionAudit.count({where:{reason:'REPAIRED'}}),1);
      await db.leadArchivePeriod.updateMany({where:{grain:'year'},data:{received:998,phones:1}});
      // Exercise a partial batch on another day and an unrecoverable disagreement.
      await db.lead.createMany({data:['x','y'].map(id=>({
        id,siteId:'s',phone:'79000000018',createdAt:new Date('2026-10-03T08:30:00Z')
      }))});
      process.env.PII_RETENTION_BATCH_SIZE = '1';
      assert.equal((await retention.purge(new Date('2027-10-04T08:31:00Z'))).deleted.leads,1);
      const repairedYear=await db.leadArchivePeriod.findFirstOrThrow({where:{grain:'year'}});
      assert.equal(repairedYear.received,3,'year must be repaired before adding a new batch');
      assert.equal(repairedYear.phones,0,'both phone numbers still have live occurrences');
      assert.equal(await db.leadRetentionAudit.count({where:{reason:'REPAIRED'}}),2);
      await db.leadArchiveMetric.updateMany({where:{day:new Date('2026-10-03'),axis:'city'},data:{received:7}});
      assert.equal((await retention.purge(new Date('2027-10-05T08:31:00Z'))).deleted.leads,0);
      assert.equal((await db.leadRetentionState.findUnique({where:{siteId:'s'}})).held,1);
      assert.equal((await retention.purge(new Date('2027-10-11T08:30:00Z'))).deleted.leads,1);
      assert.equal(await db.leadRetentionAudit.count({where:{reason:'INCOMPLETE'}}),1);
      assert.equal(await db.integrationIncident.count({where:{direction:'retention',level:'critical'}}),1);
      const badYear = await db.$queryRaw`SELECT * FROM "LeadCalendarTotals" WHERE grain='year'`;
      assert.equal(badYear[0].phones,null);
      // Restore an independent period and release its held records before day 373.
      await db.lead.createMany({data:['z1','z2'].map(id=>({
        id,siteId:'s',phone:'79000000011',launchWindow:'PARTNER_TEST',createdAt:new Date('2026-10-04T08:30:00Z')
      }))});
      const scopeDay={window:'PARTNER_TEST',day:new Date('2026-10-04'),axis:'city'};
      await retention.purge(new Date('2027-10-06T08:30:00Z'));
      await db.leadArchiveMetric.updateMany({where:scopeDay,data:{received:7}});
      assert.equal((await retention.purge(new Date('2027-10-07T08:30:00Z'))).deleted.leads,0);
      await db.leadArchiveMetric.updateMany({where:scopeDay,data:{received:1}});
      assert.equal((await retention.purge(new Date('2027-10-08T08:30:00Z'))).deleted.leads,1);
      process.env.PII_RETENTION_BATCH_SIZE = '50';
      assert.equal(result.detachedDuplicates, 1);
      assert.equal(await db.leadDecisionEvent.count(), 0);
      assert.equal((await db.lead.findUnique({ where: { id: 'c' } })).duplicateOfId, null);
      await db.lead.createMany({data:['2024-01-01','2024-02-29','2024-12-31'].map((day,i)=>({
        id:'leap-'+i,siteId:'s',phone:'79000000028',createdAt:new Date(day),launchWindow:'LIVE'
      }))});
      await retention.purge(new Date('2025-01-01T00:00:00Z'));
      const [leap]=await db.$queryRaw`SELECT * FROM "LeadCalendarTotals" WHERE grain='year' AND "window"='LIVE'`;
      assert.equal(leap.received,3);
      assert.equal(leap.phones,1);
      await retention.purge(new Date('2026-01-02T00:00:00Z'));
      const { intakeCases } = require('./helpers/lead-intake-cases.cjs');
      const { PublicLeadsController } = require('../apps/api/dist/public-leads.controller.js');
      const { AddressChecksController } = require('../apps/api/dist/address-checks.controller.js');
      const item = intakeCases().find((value) => value.type === 'callback');
      await db.site.update({ where: { id: 's' }, data: { status: 'PUBLISHED', slug: 'domru-site' } });
      await db.region.update({ where: { id: 'r' }, data: { name: 'Татарстан' } });
      await db.city.update({ where: { id: 'c' }, data: { name: 'Казань', slug: 'kazan', status: 'PUBLISHED' } });
      process.env.TARIFNIK_TARGET_PROVIDER_ID = '8';
      process.env.LEAD_INTAKE_V2 = 'true';
      process.env.REBUILD_PROVIDER = 'test';
      const addressSession = randomUUID();
      const checks = new AddressChecksController(
        { check: async () => ({ status: 'AVAILABLE', providerResponse: item.check.response }) },
        db,
        { clean: async () => item.check.response.suggestion },
      );
      const check = await checks.check({
        address: item.check.address,
        suggestion: item.check.response.suggestion,
        addressSession,
      });
      const controller = new PublicLeadsController(db, { enqueueTracked: assert.fail }, { create: assert.fail });
      const body = { ...item.input, addressSession, addressProof: check.addressProof, addressCheckId: check.checkId };
      const [one, two] = await Promise.all([controller.create(body, {}), controller.create(body, {})]);
      assert.equal(one.id, two.id);
      assert.equal('number' in one || 'reference' in one,false);
      assert.equal(await db.lead.count({ where: { submissionKey: body.submissionKey } }), 1);
      assert.equal(await db.leadDecisionEvent.count({ where: { leadId: one.id } }), 1);
      const inserted = await db.lead.findUniqueOrThrow({ where: { id: one.id } });
      assert.ok(inserted.number > 5);
      assert.equal(inserted.intakeType, 'callback');
      assert.equal(inserted.comment, item.input.comment);
      assert.equal(inserted.cityId, 'c');
      assert.equal(inserted.processingStatus, 'DECISION_PENDING');
      assert.equal(inserted.groupOutcome, 'pending');
      assert.equal(inserted.activeVariantKey, inserted.variantKey);
      const different = () => controller.create({ ...body, submissionKey: randomUUID(), comment: 'Нужен роутер' }, {});
      const repeated = await Promise.all([different(), different()]);
      assert.notEqual(repeated[0].id, repeated[1].id);
      const group = await db.lead.findMany({
        where: { intakeGroupId: inserted.intakeGroupId },
        orderBy: { groupVersion: 'asc' },
      });
      assert.deepEqual(
        group.map((r) => r.groupVersion),
        [1, 2, 3],
      );
      assert.deepEqual(
        group.map((r) => r.groupOutcome),
        ['pending', 'waiting', 'duplicate'],
      );
      assert.equal(group[1].duplicateOfId, inserted.id);
      assert.equal(group[2].duplicateOfId, group[1].id);
      assert.equal(group[2].activeVariantKey, null);
      assert.equal(group[2].reviewResolvedAt, null);
      assert.equal(group[2].reviewResolution, null);
      assert.equal(group[1].variantKey, group[2].variantKey);
      assert.equal(group[1].repeatCount, 2);
      assert.equal(group[2].processingStatus, 'DUPLICATE_SUPPRESSED');
      const cancel = await controller.create({ ...body, submissionKey: randomUUID(), comment: 'Не звоните' }, {});
      const refused = await db.lead.findUniqueOrThrow({ where: { id: cancel.id } });
      assert.equal(refused.groupOutcome, 'customer_refusal');
      assert.equal(refused.activeVariantKey, null);
      assert.equal(refused.reviewResolvedAt, null);
      assert.equal((await db.lead.findUniqueOrThrow({ where: { id: inserted.id } })).groupOutcome, 'pending');
      assert.equal(await db.leadDeliveryAttempt.count(), 0);
      const { LeadRecheckService } = require('../apps/api/dist/lead-recheck.service.js');
      const { LeadReviewService } = require('../apps/api/dist/lead-review.service.js');
      const { finishGroup } = require('../apps/api/dist/lead-group.service.js');
      let clock = new Date(),
        phones = 0,
        contracts = 0;
      const time = () => clock;
      const checksV2 = new LeadRecheckService(
        db,
        {
          cleanPhone: async (phone) => {
            phones++;
            return { kind: 'FINAL', qc: 0, normalizedPhone: phone };
          },
        },
        {
          check: async () => {
            contracts++;
            return { status: 'NOT_FOUND', active: false };
          },
        },
        {},
      );
      const row = (id) => db.lead.findUniqueOrThrow({ where: { id } });
      await Promise.all([checksV2.run(one.id, 1, time), checksV2.run(one.id, 1, time)]);
      assert.equal(phones, 1);
      assert.equal(contracts, 1);
      assert.equal((await row(one.id)).groupOutcome, 'ready');
      await checksV2.run(group[1].id, 1, time);
      assert.equal(contracts, 1);
      await db.$transaction((tx) =>
        finishGroup(tx, one.id, 'delivered', clock, {
          externalLeadId: randomUUID(),
          deliveryConfirmedAt: clock,
          externalStatus: 'created',
        }),
      );
      assert.equal((await row(group[1].id)).groupOutcome, 'pending');
      await checksV2.run(group[1].id, 1, time);
      assert.equal(contracts, 2);
      assert.equal(phones, 1);
      const review = new LeadReviewService(db);
      const reviewer = { id: 'owner', channel: 'ADMIN' };
      const target = group[1].id;
      const card = await review.card(target);
      assert.deepEqual(card.commands, ['approve', 'finish']);
      assert.ok(card.changed.includes('comment'));
      const approve = { version: card.version, command: 'approve', confirmed: true, key: randomUUID() };
      await assert.rejects(
        review.execute(target, { ...approve, confirmed: false }, reviewer),
        (e) => e.getStatus() === 400,
      );
      await db.integrationState.create({data:{key:'telegram:owner',data:{
        generation:'fixture',mode:'verified',owner:'42',bot:'101',at:Date.now(),until:0,
      }}});
      const results = await Promise.allSettled([
        review.execute(target, approve, reviewer),
        review.execute(
          target,
          { ...approve, key: randomUUID(), command: 'finish' },
          { id:'telegram:42', channel: 'TELEGRAM', generation:'fixture' },
        ),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(results.find((r) => r.status === 'rejected').reason.getStatus(), 409);
      if (results[0].status === 'fulfilled') {
        assert.deepEqual(await review.execute(target, approve, reviewer), results[0].value);
        assert.equal((await row(target)).groupOutcome, 'ready');
      }
      assert.equal(await db.leadDecisionEvent.count({ where: { leadId: target, type: 'OWNER_DECISION' } }), 1);
      assert.equal(await db.leadNotification.count(), 0);
      assert.equal(await db.leadDeliveryAttempt.count(), 0);
      const { LeadTransferService } = require('../apps/api/dist/lead-transfer.service.js');
      const { createServer } = require('node:http');
      let calls = 0,
        mode = 'unknown';
      const external = randomUUID();
      const server = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const request = JSON.parse(raw);
        calls++;
        if (!request.comment || request.utm_campaign !== 'fixture') return res.writeHead(400).end();
        res.setHeader('content-type', 'application/json');
        if (mode === 'blocked') return res.writeHead(403).end('{}');
        if (mode === 'collision') return res.end(JSON.stringify({ result:'created', appeal_id:sharedId }));
        if (mode === 'success') return res.end(JSON.stringify({ result: 'created', appeal_id: randomUUID() }));
        res.end(
          JSON.stringify(calls !== 3 ? { result: 'created' } : { result: 'created_duplicate', appeal_id: external }),
        );
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => server.close());
      process.env.TARIFNIK_API_URL = 'http://127.0.0.1:' + server.address().port + '/appeal';
      process.env.TARIFNIK_API_KEY = 'fixture';
      process.env.TARIFNIK_UTM_CAMPAIGN = 'fixture';
      const delivery = new LeadTransferService(db);
      const fresh = async (phone, comment = 'Подключить интернет') =>
        (await controller.create({ ...body, phone, submissionKey: randomUUID(), comment }, {})).id;
      const another = await fresh('79990000071');
      clock = new Date(Date.now() + 1000);
      await checksV2.run(another, 1, time);
      assert.equal((await row(another)).deliveryNextAttempt, 1);
      await Promise.all([delivery.run(another, 1, time), delivery.run(another, 1, time)]);
      assert.equal(calls, 1);
      assert.equal((await row(another)).externalLeadId, null);
      await delivery.run(another, 2, time);
      assert.equal(calls, 1);
      clock = new Date(+clock + 300000);
      await delivery.run(another, 2, time);
      assert.equal(calls, 2);
      clock = new Date(+clock + 1800000);
      await delivery.run(another, 3, time);
      assert.equal((await row(another)).externalLeadId, external);
      assert.equal((await row(another)).groupOutcome, 'delivered');
      await delivery.run(another, 3, time);
      assert.equal(calls, 3);
      const successful = await db.leadDeliveryAttempt.findFirstOrThrow({
        where: { leadId: another, attemptNumber: 3 },
      });
      const conflicting = { kind: 'accepted', id: randomUUID(), status: 'created' };
      assert.equal((await delivery.record(another, 3, successful.idempotencyKey, conflicting, clock)).conflict, true);
      assert.equal((await row(another)).externalLeadId, external);
      assert.equal(await db.leadDecisionEvent.count({ where: { leadId: another, type: 'RECEIPT_CONFLICT' } }), 1);
      // A completed original may have one duplicate reopened, never auto-delivered.
      const originalId = await fresh('79990000062');
      await checksV2.run(originalId,1,time);
      await db.$transaction(tx=>finishGroup(tx,originalId,'delivered',new Date(),{
        externalLeadId:randomUUID(),deliveryConfirmedAt:new Date(),externalStatus:'created',
      }));
      const copyId = await fresh('79990000062');
      const duplicateCard=await review.card(copyId);
      assert.deepEqual(duplicateCard.commands,['reopen_duplicate']);
      const reopen={key:randomUUID(),confirmed:true,version:duplicateCard.version,command:'reopen_duplicate'};
      await review.execute(copyId,reopen,reviewer);
      await assert.rejects(review.execute(copyId,{...reopen,key:randomUUID()},reviewer),e=>e.getStatus()===409);
      await checksV2.run(copyId,(await row(copyId)).checkRevision,time);
      const reconsidered=await review.card(copyId);
      assert.deepEqual(reconsidered.commands,['approve','finish']);
      assert.equal((await row(copyId)).deliveryReadyAt,null);
      await db.leadDecisionEvent.updateMany({where:{leadId:copyId,type:'CONTRACT_CHECK'},
        data:{createdAt:new Date(Date.now()-46*60000)}});
      const stale=await review.card(copyId);
      assert.deepEqual(stale.commands,['refresh_checks','finish']);
      await assert.rejects(review.execute(copyId,{...reopen,key:randomUUID(),command:'approve',
        version:reconsidered.version},reviewer),e=>e.getStatus()===409);
      await review.execute(copyId,{...reopen,key:randomUUID(),command:'finish',version:stale.version},reviewer);
      assert.deepEqual((await review.card(copyId)).commands,[]);
      const invalid = await fresh('79990000072', 'Списали деньги');
      const activeChecks = new LeadRecheckService(
        db,
        { cleanPhone: async (phone) => ({ kind: 'FINAL', qc: 0, normalizedPhone: phone }) },
        { check: async () => ({ status: 'ACTIVE', active: true }) },
        {},
      );
      await activeChecks.run(invalid, 1, time);
      assert.equal((await row(invalid)).groupOutcome, 'active_contract');
      assert.deepEqual((await review.card(invalid)).commands, []);
      const broken = await fresh('79990000073');
      const errors = new LeadRecheckService(
        db,
        { cleanPhone: async () => ({ kind: 'TECHNICAL_ERROR', errorCode: 'FIXTURE' }) },
        {},
        {},
      );
      for (const [rev, delta] of [
        [1, 0],
        [2, 5],
        [3, 30],
      ]) {
        clock = new Date(+clock + delta * 60000);
        await errors.run(broken, rev, time);
      }
      const cardBad = await review.card(broken);
      assert.deepEqual(cardBad.commands, ['recheck_phone', 'finish']);
      await review.execute(
        broken,
        { key: randomUUID(), confirmed: true, version: cardBad.version, command: 'recheck_phone' },
        reviewer,
      );
      assert.equal((await errors.run(broken, 4, time)).skipped, true);
      const pending = (await errors.due(clock)).find((item) => item.id === broken);
      assert.ok(pending);
      await errors.run(broken, pending.checkRevision, time);
      assert.equal((await row(broken)).groupOutcome, 'review');
      const missed = await fresh('79990000074');
      await checksV2.run(missed, 1, time);
      const lost = new LeadTransferService(db);
      const sendLost = async (n) => {
        await lost.run(missed, n, time);
        return row(missed);
      };
      assert.equal((await sendLost(1)).deliveryNextAttempt, 2);
      clock = new Date(+clock + 300000);
      assert.equal((await sendLost(2)).deliveryNextAttempt, 3);
      clock = new Date(+clock + 1800000);
      assert.equal((await sendLost(3)).groupOutcome, 'reconcile');
      const unresolved = await review.card(missed);
      assert.equal(unresolved.attempts, 3);
      assert.deepEqual(unresolved.commands, ['confirm_delivery', 'retry_delivery', 'close_unknown']);
      const close = { key: randomUUID(), confirmed: true, version: unresolved.version, command: 'close_unknown' };
      await review.execute(missed, close, reviewer);
      const lateCard = await review.card(missed);
      assert.equal(lateCard.outcome, 'unconfirmed');
      const awaitingReceipt = await fresh('79990000074');
      await checksV2.run(awaitingReceipt, 1, time);
      assert.equal((await row(awaitingReceipt)).groupOutcome, 'review');
      const changedCard = await review.card(missed);
      assert.notEqual(changedCard.version, lateCard.version);
      const receipt = {
        key: randomUUID(),
        version: changedCard.version,
        command: 'confirm_delivery',
        confirmed: true,
        externalId: external,
      };
      await assert.rejects(review.execute(missed, receipt, reviewer), (e) => e.getStatus() === 409);
      const { externalId: ignored, ...withoutId } = receipt;
      await review.execute(missed, withoutId, reviewer);
      const verified = await row(missed);
      assert.equal(verified.externalLeadId, null);
      assert.equal(verified.externalStatus, 'operator_verified');
      const attempt = await db.leadDeliveryAttempt.findFirstOrThrow({ where:{leadId:missed,attemptNumber:3} });
      const lateReceipt = { kind:'accepted', id:randomUUID(), status:'created' };
      const lateTime = new Date(+verified.deliveryConfirmedAt + 120000);
      await lost.record(missed,3,attempt.idempotencyKey,lateReceipt,lateTime);
      const enriched = await row(missed);
      assert.equal(enriched.externalLeadId,lateReceipt.id);
      assert.equal(enriched.externalStatus,'operator_verified');
      assert.equal(+enriched.deliveryConfirmedAt,+verified.deliveryConfirmedAt);
      assert.equal(+enriched.groupEndedAt,+verified.groupEndedAt);
      assert.equal(await db.leadDecisionEvent.count({where:{leadId:missed,type:'GROUP_RESULT',outcome:'delivered'}}),1);
      assert.equal((await row(missed)).groupOutcome, 'delivered');
      assert.equal((await row(awaitingReceipt)).groupOutcome, 'duplicate');
      assert.deepEqual((await review.card(awaitingReceipt)).commands, []);
      // Persisted recovery across service instances, without external services or real sleeps.
      const queued = [];
      for (let i = 0; i < 30; i++) {
        const id = await fresh('799900001' + String(i).padStart(2, '0'));
        await checksV2.run(id, 1, time);
        queued.push(id);
      }
      const before = calls;
      mode = 'success';
      await lost.run(queued[0], 1, time);
      assert.equal(calls, before);
      clock = new Date(+clock + 60000);
      let runner = lost;
      for (const [index, id] of queued.entries()) {
        if (index === 4) runner = new LeadTransferService(db);
        if (index === 0) await Promise.all([runner.run(id, 1, time), new LeadTransferService(db).run(id, 1, time)]);
        else await runner.run(id, 1, time);
        assert.equal(calls, before + index + 1);
        const delay = index < 5 ? 5000 : 2000;
        assert.equal(await runner.wakeDelay(inserted.siteId, clock), delay);
        clock = new Date(+clock + delay);
      }
      assert.equal(await db.lead.count({ where: { id: { in: queued }, groupOutcome: 'delivered' } }), 30);
      const paused = await fresh('79990000210');
      await checksV2.run(paused, 1, time);
      mode = 'blocked';
      await runner.run(paused, 1, time);
      clock = new Date(+clock + 300000);
      assert.deepEqual(await runner.due(clock), []);
      const pausedCard = await review.card(paused);
      assert.equal(pausedCard.channelMode, 'config');
      assert.equal(pausedCard.nextAt, null);
      assert.equal((await runner.run(paused, 2, time)).skipped, true);
      process.env.TARIFNIK_API_KEY = 'fixture-replaced';
      assert.equal((await runner.due(clock)).length, 1);
      mode = 'success';
      await runner.run(paused, 2, time);
      assert.equal((await row(paused)).groupOutcome, 'delivered');
      const interrupted = await fresh('79990000211');
      await checksV2.run(interrupted, 1, time);
      const token = randomUUID();
      await db.lead.update({
        where: { id: interrupted },
        data: { groupOutcome: 'sending', decisionLeaseUntil: clock, checkLeaseKey: token },
      });
      await db.leadDeliveryAttempt.create({
        data: {
          leadId: interrupted,
          attemptNumber: 1,
          channel: 'API',
          status: 'OUTCOME_UNKNOWN',
          idempotencyKey: token,
        },
      });
      const restarted = new LeadTransferService(db);
      await restarted.due(clock);
      assert.equal((await row(interrupted)).deliveryNextAttempt, 2);
      const late = { kind: 'accepted', id: randomUUID(), status: 'created' };
      await restarted.record(interrupted, 1, token, late, clock);
      assert.equal((await row(interrupted)).deliveryNextAttempt, null);
      assert.equal((await restarted.run(interrupted, 2, time)).skipped, true);
      assert.equal((await row(interrupted)).externalLeadId, late.id);
      // The historical SQL trigger clears the transient resolution on an unknown
      // outcome. A manual retry may use only the approval for this check revision.
      const manual = await fresh('79990000212', 'Списали деньги');
      await checksV2.run(manual, 1, time);
      const initialCard = await review.card(manual);
      assert.ok(initialCard.commands.includes('approve'));
      await review.execute(
        manual,
        { key: randomUUID(), confirmed: true, version: initialCard.version, command: 'approve' },
        reviewer,
      );
      await db.lead.update({ where: { id: manual }, data: { deliveryReadyAt: clock, deliveryDueAt: clock } });
      mode = 'unknown';
      for (const [number, delta] of [
        [1, 60],
        [2, 300],
        [3, 1800],
      ]) {
        clock = new Date(+clock + delta * 1000);
        assert.equal((await runner.run(manual, number, time)).delivered, false);
      }
      const reconcile = await review.card(manual);
      assert.equal(reconcile.outcome, 'reconcile');
      await review.execute(
        manual,
        {
          key: randomUUID(),
          confirmed: true,
          version: reconcile.version,
          command: 'retry_delivery',
          acknowledgeDuplicate: true,
        },
        reviewer,
      );
      clock = new Date(+clock + 16 * 60000);
      mode = 'success';
      await runner.run(manual, 4, time);
      assert.equal((await row(manual)).groupOutcome, 'delivered');
      // #759: the automatic route must also survive the uncertain outcome.
      mode = 'unknown';
      const automatic = await fresh('79990000213');
      await checksV2.run(automatic, 1, time);
      for (const [number, delta] of [[1,1],[2,5],[3,30]]) {
        clock = new Date(+clock + delta * 60000);
        await runner.run(automatic, number, time);
      }
      const exhausted = await review.card(automatic);
      assert.equal(exhausted.outcome,'reconcile');
      const retry = {key:randomUUID(),confirmed:true,version:exhausted.version,command:'retry_delivery',acknowledgeDuplicate:true};
      await review.execute(automatic,retry,reviewer);
      await review.execute(automatic,retry,reviewer);
      await assert.rejects(review.execute(automatic,{...retry,key:randomUUID()},reviewer),e=>e.getStatus()===409);
      mode='success';
      clock=new Date(+clock+16*60000);
      const beforeReplay=calls;
      await Promise.all([runner.run(automatic,4,time),new LeadTransferService(db).run(automatic,4,time)]);
      assert.equal(calls,beforeReplay+1,'one automatic-origin replay');
      assert.equal((await row(automatic)).groupOutcome,'delivered');
      assert.ok((await runner.run(automatic,4,time)).skipped);
      // #760: two independent phones must not claim the same partner receipt.
      const priorConflicts=await db.integrationIncident.count({where:{direction:'receipt-conflict'}});
      const sharedId=randomUUID();
      mode='collision';
      clock=new Date(+clock+10000);
      const competing=await Promise.all(['79990000214','79990000215'].map(phone=>fresh(phone)));
      for(const id of competing) await checksV2.run(id,1,time);
      await db.leadChannel.update({where:{siteId:inserted.siteId},data:{state:{mode:'open',next:0,failures:0,probes:0,completed:0}}});
      await Promise.all(competing.map(id=>new LeadTransferService(db).run(id,1,time)));
      const pair=await Promise.all(competing.map(row));
      assert.deepEqual(pair.map(r=>r.groupOutcome).sort(),['delivered','reconcile']);
      const winner=pair.find(r=>r.externalLeadId===sharedId);
      const loser=pair.find(r=>r.id!==winner.id);
      assert.equal(loser.deliveryConfirmedAt,null);
      assert.equal(loser.externalLeadId,null);
      assert.equal(await db.leadDeliveryAttempt.count({where:{leadId:loser.id,status:'SUCCEEDED'}}),0);
      const original=await db.leadDeliveryAttempt.findFirstOrThrow({where:{leadId:winner.id}});
      const anotherId={kind:'accepted',id:randomUUID(),status:'created'};
      for(let i=0;i<2;i++) await runner.record(winner.id,1,original.idempotencyKey,anotherId,clock);
      assert.equal((await row(winner.id)).externalLeadId,sharedId);
      assert.equal(await db.leadDecisionEvent.count({where:{leadId:winner.id,type:'RECEIPT_CONFLICT'}}),1);
      assert.equal(await db.integrationIncident.count({where:{direction:'receipt-conflict'}}),priorConflicts+2);
      mode='success';
      // D03 and D07. Schedules use synthetic clocks. No provider is contacted.
      const { defaultDomruProfileCatalog } = require('../apps/api/dist/domru-profile-catalog.js');
      const mock = t.mock.method(defaultDomruProfileCatalog, 'resolve', () => null);
      const lostProfiles = new LeadRecheckService(
        db,
        { cleanPhone: async (phone) => ({ kind: 'FINAL', qc: 0, normalizedPhone: phone }) },
        { check: async () => ({ status: 'NOT_CONFIGURED', active: null, reason: 'PROFILE_MISSING' }) },
        {},
      );
      const regional = [];
      for (let i = 0; i < 15; i++) {
        const id = await fresh('799900003' + String(i).padStart(2, '0'));
        await lostProfiles.run(id, 1, time);
        regional.push(id);
      }
      const issues = await lostProfiles.resumeProfiles();
      assert.equal(issues.size, 1);
      assert.equal([...issues.values()][0], 15);
      assert.equal((await review.card(regional[0])).profileCount, 15);
      mock.mock.mockImplementation(() => ({ mode: 'fixture' }));
      await lostProfiles.resumeProfiles();
      const scheduled = (await checksV2.due(clock)).filter((x) => regional.includes(x.id));
      assert.equal(scheduled.length, 15);
      const beforeContracts = contracts;
      for (const check of scheduled) await checksV2.run(check.id, check.checkRevision, time);
      assert.equal(contracts - beforeContracts, 15);
      assert.equal(await db.lead.count({ where: { id: { in: regional }, groupOutcome: 'ready' } }), 15);
      mock.mock.restore();
      t.diagnostic('15 missing profiles -> 1 group -> 15 fresh contract checks');
      let phoneCount = 0,
        houseCount = 0,
        contractCount = 0;
      const ageService = new LeadRecheckService(
        db,
        {
          cleanPhone: async (phone) => {
            phoneCount++;
            return { kind: 'FINAL', qc: 0, normalizedPhone: phone };
          },
        },
        {
          check: async () => {
            contractCount++;
            return { status: 'NOT_FOUND', active: false };
          },
        },
        {
          check: async () => {
            houseCount++;
            return { status: 'AVAILABLE', available: true, providerResponse: item.check.response };
          },
        },
      );
      for (const [index, minutes] of [59, 60, 1440, 1441].entries()) {
        clock = new Date(+clock + 10000);
        const id = await fresh('7999000040' + index);
        await ageService.run(id, 1, time);
        const freshPhone = phoneCount,
          previousHouse = houseCount,
          previousContract = contractCount;
        const previousCalls = calls;
        clock = new Date(+clock + minutes * 60000);
        await runner.run(id, 1, time);
        let rec = await row(id);
        if (minutes < 60) {
          assert.equal(rec.groupOutcome, 'delivered');
          assert.equal(calls, previousCalls + 1);
        } else {
          assert.equal(calls, previousCalls);
          assert.equal(rec.groupOutcome, 'pending');
          assert.equal(rec.recheckHouse, true);
          assert.equal(rec.bypassPhoneCache, minutes > 1440);
          await ageService.run(id, rec.checkRevision, time);
          rec = await row(id);
          assert.equal(rec.groupOutcome, 'ready');
          assert.equal(houseCount, previousHouse + 1);
          assert.equal(contractCount, previousContract + 1);
          assert.equal(rec.deliveryNextAttempt, 1);
          assert.equal(phoneCount, freshPhone + Number(minutes > 1440));
          assert.equal(rec.phoneCheckAttempt, 1);
        }
        t.diagnostic(
          'wait ' +
            minutes +
            ' minutes: ' +
            (phoneCount - freshPhone) +
            ' additional phone, ' +
            (houseCount - previousHouse) +
            ' house, ' +
            (contractCount - previousContract) +
            ' contract',
        );
      }
      const { readLeadJournal } = require('../apps/api/dist/lead-journal.js');
      const { exportLeadJournal } = require('../apps/api/dist/lead-journal-export.js');
      const date = new Date(Date.now() + 10800000).toISOString().slice(0, 10);
      const filters = { from: date, to: date, limit: 100 };
      const list = await readLeadJournal(db, filters);
      assert.equal(list.items.find((item) => item.id === missed).outcomeReason, 'operator_verified');
      assert.equal(list.items.find((item) => item.id === cancel.id).outcomeReason, 'customer_refusal');
      assert.equal(list.items.find((item) => item.id === another).delivery, 'accepted');
      const { IntegrationMonitor }=require('../apps/api/dist/integration-monitor.service.js');
      const { TelegramService }=require('../apps/api/dist/telegram.controller.js');
      const monitor=new IntegrationMonitor(db), bot=new TelegramService(db,review,monitor);
      const identity={owner:'42',bot:'102'};
      const start=await bot.handle('start',identity);
      await assert.rejects(bot.handle('home',{...identity,generation:start.generation}),e=>e.getStatus()===403);
      const approved=await bot.change('approve',{...identity,generation:start.generation},true);
      const test=await bot.change('test',{...identity,generation:approved.generation},true);
      const auth=await bot.handle('confirm',{...identity,generation:test.generation});
      const who={...identity,generation:auth.generation};
      await assert.rejects(bot.handle('list',{...who,owner:'17'}),e=>e.getStatus()===403);
      const home=await bot.handle('home',who);
      assert.equal(home.revision,0);
      const updated=await bot.handle('settings',{...who,preference:'night',value:false,revision:0});
      assert.equal(updated.revision,1);
      const pause=Date.now()+3600000;
      await assert.rejects(bot.handle('settings',{...who,preference:'pauseUntil',value:pause,revision:1}));
      const pausedPrefs=await bot.handle('settings',{...who,preference:'pauseUntil',value:pause,revision:1,confirmed:true});
      assert.equal(pausedPrefs.settings.pauseUntil,pause);
      await bot.handle('settings',{...who,preference:'pauseUntil',value:0,revision:pausedPrefs.revision,confirmed:true});
      await assert.rejects(bot.handle('settings',{...who,preference:'night',value:true,revision:0}),e=>e.getStatus()===409);
      const dup=await bot.handle('list',{...who,query:String(inserted.number)});
      assert.equal(dup.count,1);
      assert.equal(dup.items[0].number,inserted.number);
      const backlogPage=await bot.handle('waiting',who);
      assert.equal(backlogPage.items.length,5);
      assert.ok(backlogPage.items.every((r,i,a)=>!i||r.createdAt>=a[i-1].createdAt));
      assert.ok(backlogPage.items.every(r=>['none','address','full'].includes(r.checks)));
      const cardDetails=await bot.handle('card',{...who,number:inserted.number});
      assert.equal(cardDetails.phone,inserted.phone);
      assert.equal(cardDetails.outcome,'delivered');
      assert.equal(cardDetails.recipient,'simulator');
      assert.deepEqual(await bot.handle('next',who),{});
      const view=await monitor.snapshot(inserted.siteId);
      assert.ok(view.events.length>0&&view.events.length<=5);
      for(const transfer of ['sent','wait','retry','reconcile']){
        const selected=await readLeadJournal(db,{...filters,from:transfer==='sent'?date:'2020-01-01',transfer});
        assert.equal(view.transfers[transfer],selected.pageInfo.total,transfer);
      }
      const updatedPrefs=await monitor.settings(inserted.siteId,{revision:0,patch:{repeat:120}});
      assert.equal(updatedPrefs.settings.night,false);
      await assert.rejects(monitor.settings(inserted.siteId,{revision:0,patch:{sound:false},confirmed:true}),e=>e.getStatus()===409);
      for(let i=1;i<=3;i++){
        await monitor.record('statistics',String(i),false);
        assert.equal(await db.integrationIncident.count({where:{direction:'statistics',closedAt:null}}),i===3?1:0);
      }
      await monitor.record('statistics','4',true);
      assert.equal(await db.integrationIncident.count({where:{direction:'statistics',closedAt:null}}),0);
      for(const id of ['a','b','a','c']) await monitor.record('coverage',id,false);
      assert.equal((await monitor.snapshot(inserted.siteId)).signals.coverage.level,'critical');
      assert.ok(await monitor.waitUntil('coverage'));
      await monitor.record('coverage','d',true);
      assert.equal((await monitor.snapshot(inserted.siteId)).signals.coverage.level,'ok');
      const pausedContract=await fresh('79990000216');
      const pausedChecks=new LeadRecheckService(db,{
        cleanPhone:async phone=>({kind:'FINAL',qc:0,normalizedPhone:phone})
      },{check:async()=>assert.fail('paused contract')},{},{
        waitUntil:async d=>d==='contract'?new Date(+clock+60000):null,record:async()=>{}
      });
      await pausedChecks.run(pausedContract,1,time);
      assert.equal((await row(pausedContract)).phoneCheckStatus,'PASSED');
      assert.equal(await db.leadDecisionEvent.count({where:{leadId:pausedContract,type:'PHONE_CHECK'}}),1);
      const limited=await fresh('79990000217');
      await db.lead.update({where:{id:limited},data:{recheckHouse:true}});
      const retryMonitor=new IntegrationMonitor(db);
      await db.integrationState.deleteMany({where:{key:'coverage'}});
      const limiter=new LeadRecheckService(db,{},{},{check:async()=>({status:'ERROR',retryAfter:900})},retryMonitor);
      const earliest=Date.now()+900000;
      await limiter.run(limited,1,time);
      assert.ok(+(await row(limited)).checkDueAt>=earliest);
      assert.ok(+(await retryMonitor.waitUntil('coverage'))>=earliest);
      await db.integrationState.deleteMany({where:{key:'tarifnik'}});
      await monitor.record('contract','profile1',true);
      assert.equal((await monitor.snapshot(inserted.siteId)).signals.tarifnik,undefined);
      const priorFlag=process.env.TELEGRAM_CARDS_ENABLED;
      try {
        process.env.TELEGRAM_CARDS_ENABLED='true';
        const historical=await fresh('79990000047','Не звоните');
        assert.equal((await bot.handle('home',who)).enabled,false);
        assert.deepEqual(await bot.handle('next',who),{});
        await assert.rejects(bot.enableDelivery('stale'),e=>e.getStatus()===409);
        const queue=await bot.deliveryStatus();
        assert.equal(queue.enabledAt,null);
        assert.deepEqual(queue.mail,{waiting:0,retries:0,running:0});
        const pendingMail=await db.leadNotification.create({data:{leadId:historical,status:'RETRYING',attempts:1}});
        assert.deepEqual((await bot.deliveryStatus()).mail,{waiting:0,retries:1,running:0});
        await assert.rejects(bot.enableDelivery(auth.generation),e=>e.getStatus()===409);
        await db.leadNotification.delete({where:{id:pendingMail.id}});
        const [cutover,second]=await Promise.all([bot.enableDelivery(auth.generation),bot.enableDelivery(auth.generation)]);
        assert.deepEqual(second,cutover);
        assert.equal((await bot.handle('home',who)).enabled,true);
        const summary=await monitor.snapshot(inserted.siteId);
        assert.deepEqual(summary.telegramDelivery,{binding:'verified',enabled:true});
        assert.equal(summary.signals['telegram:owner'],undefined);
        assert.equal(summary.signals['telegram:delivery'],undefined);
        assert.deepEqual(await bot.handle('next',who),{});
        assert.equal(await db.telegramCard.count({where:{leadId:historical}}),0);
        const eligible=await fresh('79990000049');
        assert.deepEqual(await bot.handle('next',who),{});
        clock = new Date(Date.now()+1000);
        await checksV2.run(eligible,1,time);
        assert.deepEqual(await bot.handle('next',who),{});
        await delivery.run(eligible,1,time);
        const accepted=await bot.handle('next',who);
        assert.equal(accepted.number,(await row(eligible)).number);
        await db.lead.update({where:{id:eligible},data:{configurationSnapshot:{tariff:{name:'Тариф из конфигурации'}},interestSnapshot:require('../apps/api/generated').Prisma.DbNull,
          updatedAt:accepted.version}});
        const acceptedCard=await bot.handle('card',{...who,number:accepted.number});
        assert.equal(acceptedCard.outcome,'delivered');
        assert.equal(acceptedCard.interest,'Тариф из конфигурации');
        const result=await bot.handle('browse',{...who,query:acceptedCard.reference,filters:{status:'duplicate'},period:'all'});
        assert.equal(result.count,0);
        assert.equal(result.globalCount,1);
        await bot.handle('ack',{...who,...accepted,version:accepted.version.toISOString(),messageId:122});
        assert.deepEqual(await bot.handle('next',who),{});
        const client=await fresh('79990000063','Не звоните');
        assert.deepEqual(await bot.enableDelivery(auth.generation),cutover);
        const next=await bot.handle('next',who);
        assert.equal(next.number,(await row(client)).number);
        assert.deepEqual(await bot.handle('next',who),{});
        const card=await bot.handle('card',{...who,number:next.number});
        assert.equal(card.number,next.number);
        await bot.handle('ack',{...who,...next,version:next.version.toISOString(),messageId:123});
        assert.equal((await monitor.snapshot(inserted.siteId)).signals.telegram.level,'ok');
        assert.deepEqual(await bot.handle('next',who),{});
        await db.lead.update({where:{id:client},data:{comment:'Изменено'}});
        const again=await bot.handle('next',who);
        assert.equal(again.messageId,123);
        await bot.handle('ack',{...who,...again,version:again.version.toISOString(),failure:true,format:true});
        assert.equal((await db.telegramCard.findFirstOrThrow({where:{leadId:client}})).attempt,1);
        const expire=()=>db.telegramCard.updateMany({where:{leadId:client},data:{nextAt:new Date(0)}});
        for(let i=2;i<=4;i++){
          await expire();
          const item=await bot.handle('next',who);
          const answer=await bot.handle('ack',{...who,...item,version:item.version.toISOString(),failure:true,format:true});
          assert.equal(answer.exhausted,i===4);
          await monitor.record('telegram','other-success',true);
        }
        assert.deepEqual(await bot.handle('next',who),{});
        const incidents=await bot.handle('incidents',{...who,filter:'telegram',period:30});
        const issue=incidents.items.find(x=>x.direction==='telegram-card'&&!x.closedAt);
        assert.ok(issue);
        await bot.handle('alertReceipt',{...who,incident:issue.id,filter:'telegram'});
        const detail=await bot.handle('incidents',{...who,incident:issue.id});
        assert.ok(detail.events.some(e=>e.event==='telegram'));
        const {flushNotices}=require('../apps/api/dist/incident-notices.js');
        const previous=process.env.TELEGRAM_TECHNICAL_EMAIL_ENABLED;
        const automaticMail=monitor.dispatchMail;
        monitor.dispatchMail=async()=>{}; // Explicitly drive both competing dispatchers below.
        process.env.TELEGRAM_TECHNICAL_EMAIL_ENABLED='true';
        const sent=[];
        const mail={notifyBotIncident:async(...a)=>sent.push(a)};
        const flush=()=>flushNotices(db,mail);
        try{
          await Promise.all([flush(),flush()]);
          const own=()=>sent.filter(([key])=>key.startsWith(issue.id));
          assert.equal(own().length,1);
          await expire();
          const restored=await bot.handle('next',who);
          assert.equal(restored.messageId,123);
          await bot.handle('ack',{...who,...restored,version:restored.version.toISOString(),messageId:123});
          await flush();
          assert.equal(own().length,2);
          assert.equal(own()[1][2],true);
        }finally{
          monitor.dispatchMail=automaticMail;
          if(previous===undefined)delete process.env.TELEGRAM_TECHNICAL_EMAIL_ENABLED;
          else process.env.TELEGRAM_TECHNICAL_EMAIL_ENABLED=previous;
        }
        const events=[{at:Math.floor(Date.now()/1000)-70,failures:1}];
        for(let i=0;i<2;i++)assert.equal((await bot.handle('heartbeat',{failures:1,events})).recorded,1);
        assert.deepEqual((await bot.watch()).history,events);
        const stoppedWatch={failures:3,events:[],blocked:true};
        await bot.handle('heartbeat',stoppedWatch);
        const watch=await bot.watch();
        assert.equal(watch.blocked,true);
        await bot.watch(true,watch.revision);
        await assert.rejects(bot.watch(true,watch.revision),e=>e.getStatus()===409);
        assert.ok((await bot.handle('heartbeat',stoppedWatch)).restart);
        await bot.handle('heartbeat',{failures:0,received:Date.now()});
        assert.equal((await bot.watch()).blocked,false);
        assert.deepEqual((await bot.watch()).history,events);
        const delayed=await db.lead.create({data:{id:'catchup-delayed',siteId:'s',phone:'79000000018',
          createdAt:new Date(Date.now()-600000),intakeVersion:2,launchWindow:'PRELAUNCH',groupOutcome:'ready'}});
        // The owner binding also predates this simulated outage.
        await db.integrationState.update({where:{key:'telegram:owner'},data:{data:{...auth,at:Date.now()-700000}}});
        await monitor.record('delivery',delayed.id,false,true,0,'config');
        const quiet=await bot.handle('next',who);
        assert.equal(quiet.number,delayed.number);
        assert.equal(quiet.silent,true);
        await bot.handle('ack',{...who,...quiet,version:quiet.version.toISOString(),messageId:124});
        await monitor.record('delivery',delayed.id,true);
        await db.lead.update({where:{id:delayed.id},data:{groupOutcome:'closed'}});
        const update=await bot.handle('next',who);
        assert.equal(update.messageId,124);
        await bot.handle('ack',{...who,...update,version:update.version.toISOString(),messageId:124});
        await db.lead.delete({where:{id:delayed.id}});
        await db.integrationState.update({where:{key:'telegram:owner'},data:{data:auth}});
        await db.lead.createMany({data:Array.from({length:101},(_,index)=>({
          id:'catchup-'+index,siteId:'s',phone:'79000000018',createdAt:new Date(),intakeVersion:2,
          launchWindow:'PRELAUNCH',groupOutcome:'closed'
        }))});
        await bot.handle('transportDown',who);
        assert.equal((await monitor.snapshot(inserted.siteId)).signals.telegram.level,'critical');
        assert.deepEqual(await bot.handle('next',who),{});
        const backlog=await bot.handle('connected',who);
        assert.equal(backlog.choice,'pending');
        assert.ok(backlog.total>=101);
        assert.equal((await bot.handle('connected',who)).revision,backlog.revision);
        await assert.rejects(bot.handle('catchup',{...who,revision:backlog.revision+1,filter:'skip'}),e=>e.getStatus()===409);
        const decision=await bot.handle('catchup',{...who,revision:backlog.revision,filter:'skip'});
        assert.equal(decision.choice,'skip');
        await assert.rejects(bot.handle('catchup',{...who,revision:backlog.revision,filter:'all'}),e=>e.getStatus()===409);
        await monitor.record('telegram',client,true);
        assert.equal((await bot.handle('next',who)).number,undefined);
        await db.lead.update({where:{id:'catchup-42'},data:{groupOutcome:'review',allowedCommands:['finish']}});
        assert.equal((await bot.handle('next',who)).number,(await row('catchup-42')).number);
        await db.lead.deleteMany({where:{id:{startsWith:'catchup-'}}});
        const prefs=(await bot.handle('home',who)).revision;
        const p=await bot.handle('settings',{...who,preference:'pauseUntil',value:Date.now()+10000,revision:prefs,confirmed:true});
        await bot.handle('settings',{...who,preference:'pauseUntil',value:0,revision:p.revision,confirmed:true});
        assert.equal((await bot.handle('next',who)).resumed,true);
        assert.equal((await bot.handle('connected',who)).manual,true);
        await assert.rejects(bot.handle('probe',{...who,filter:'contract',confirmed:true}),e=>e.getStatus()===400);
      } finally {
        if(priorFlag==null)delete process.env.TELEGRAM_CARDS_ENABLED;
        else process.env.TELEGRAM_CARDS_ENABLED=priorFlag;
      }
      // A review pass freezes membership, while completed items always leave the active set.
      const current=await db.lead.findUniqueOrThrow({where:{id:inserted.id},
        select:{groupEndedAt:true,groupOutcome:true,allowedCommands:true}});
      const task={groupEndedAt:null,groupOutcome:'review',allowedCommands:['finish']};
      await db.lead.update({where:{id:inserted.id},data:task});
      const run=await bot.handle('passStart',who);
      assert.ok(run.remaining>0);
      const skip=await bot.handle('passSkip',{...who,number:run.next,revision:run.revision});
      assert.equal(skip.skipped,1);
      await assert.rejects(bot.handle('passSkip',{...who,number:run.next,revision:run.revision}),e=>e.getStatus()===409);
      const resumed=await bot.handle('passContinue',who);
      assert.equal(resumed.skipped,1);
      assert.equal(resumed.remaining,run.remaining-1);
      assert.equal((await bot.handle('passReturn',{...who,revision:resumed.revision})).next,run.next);
      await db.lead.update({where:{id:inserted.id},data:current});
      assert.equal((await bot.handle('passContinue',who)).completed,1);
      await bot.change('block',who,true);
      assert.equal(await db.integrationState.count({where:{key:'telegram:pass'}}),0);
      await assert.rejects(bot.handle('card',{...who,number:inserted.number}),e=>e.getStatus()===409);
      // Exercise the same synthetic catalogue and all seven public entry points end to end.
      const {tariff}=require('./helpers/lead-intake-cases.cjs');
      await db.tariff.create({data:{...tariff,cityId:'c',providerId:'p',serviceType:'INTERNET',
        identityKey:'fixture-identity',status:'PUBLISHED'}});
      const globalPages=[
        {id:'router-page',slug:'wifi-router',type:'EQUIPMENT_ROUTER',content:{version:'1.0.0'}},
        {id:'tv-page',slug:'movix',type:'EQUIPMENT_TV_BOX',content:{version:'1.0.0'}},
      ];
      for (const page of globalPages) await db.page.create({data:{...page,siteId:'s',title:page.slug,status:'PUBLISHED'}});
      await db.sitePublication.create({data:{siteId:'s',siteRevision:1,triggerEntity:'SITE',triggerEntityId:'s',status:'SUCCEEDED',
        catalog:{globalPages,routes:globalPages.map(p=>({path:'/'+p.slug})),cities:[
          {id:'c',name:'Казань',slug:'kazan',tariffs:[tariff]},
          {id:'c2',name:'Санкт-Петербург',slug:'sankt-peterburg',tariffs:[tariff]},
        ]}}});
      await db.leadChannel.updateMany({where:{siteId:'s'},data:{state:{mode:'open',next:0,failures:0,probes:0,completed:0}}});
      const numbers=new Set();
      mode='success';
      for(const [idx,flow] of intakeCases().entries()){
        const addressSession=randomUUID(),beforeCalls=calls;
        const proof=await checks.check({address:flow.check.address,suggestion:flow.check.response.suggestion,addressSession,objectType:flow.check.objectType});
        const data={...flow.input,phone:'7999000050'+idx,addressSession,addressProof:proof.addressProof,
          addressCheckId:proof.checkId,submissionKey:randomUUID()};
        await assert.rejects(controller.create({...data,addressProof:'0'.repeat(64)},{}));
        assert.equal(await db.lead.count({where:{submissionKey:data.submissionKey}}),0);
        const first=await controller.create(data,{});
        const replay=await controller.create(data,{});
        assert.equal(first.id,replay.id);
        const received=await row(first.id);
        numbers.add(received.number);
        assert.equal(received.intakeType,flow.type);
        assert.equal(received.pageUrl,flow.expected.record.pageUrl);
        assert.equal(received.placement,flow.input.placement);
        assert.equal(received.attributionSnapshot.firstTouch.utm.utm_campaign,'ad-first');
        assert.equal(received.formName,flow.input.formName);
        assert.equal(received.utm.utm_campaign,'ad-last');
        clock=new Date(Date.now()+1000);
        await checksV2.run(first.id,1,time);
        assert.equal((await row(first.id)).groupOutcome,'ready',flow.type);
        await delivery.run(first.id,1,time);
        await delivery.run(first.id,1,time);
        assert.equal(calls-beforeCalls,1,flow.type);
        assert.equal((await row(first.id)).groupOutcome,'delivered',flow.type);
        assert.equal(await db.leadNotification.count({where:{leadId:first.id}}),0);
        t.diagnostic(flow.type+' • 1 lead • 1 local POST • delivered • 0 external notifications');
      }
      assert.equal(numbers.size,7);
      const finalList=await readLeadJournal(db,filters);
      const seven=finalList.items.filter(item=>numbers.has(item.number));
      assert.equal(seven.length,7);
      assert.ok(seven.every(item=>item.recipient==='simulator'));
      assert.equal(seven.every(item=>item.delivery==='accepted'),true);
      assert.equal(new Set(seven.map(item=>item.intakeType)).size,7);
      const {CrmLeadsController}=require('../apps/api/dist/crm-leads.controller.js');
      const journalApi=new CrmLeadsController(db,null,null,null,null,review);
      const {placementLabels}=require('../apps/api/dist/lead-journal-labels.js');
      for(const item of seven){
        const detail=await journalApi.journalDetail(item.id);
        assert.equal(detail.recipient,'simulator');
        assert.equal(detail.reference,item.reference);
        assert.ok(placementLabels[detail.placement],item.intakeType);
        assert.equal(detail.delivery,'accepted');
      }
      const {searchTelegram}=require('../apps/api/dist/telegram-search.js');
      const catalogue=await searchTelegram(db,{filters:{status:'delivered',city:'Казань'},facet:'type'});
      assert.equal(catalogue.options.length,7);
      const onlyRouter=await searchTelegram(db,{filters:{type:'router',method:'automatic'}});
      assert.equal(onlyRouter.count,1);
      const byId=await searchTelegram(db,{query:onlyRouter.items[0].reference});
      assert.equal(byId.count,1);
      const findByPhone=await searchTelegram(db,{query:'8 (999) 000-05-05'});
      assert.equal(findByPhone.items[0].reference,byId.items[0].reference);
      const method=await searchTelegram(db,{filters:{method:'confirmed'},facet:'reason'});
      assert.ok(method.count>=1);
      const bytes = await exportLeadJournal(db, filters);
      // Cutover uses the database clock. Never let this test leave the process.
      const apiUrl='https://dealers-api.tarifnik.ru/api/v3.0/appeal/create';
      const requests=[];
      t.mock.method(globalThis,'fetch',async(url,options)=>{
        assert.equal(url,apiUrl);
        assert.equal(options.redirect,'manual');
        assert.equal(options.headers.authorization,'Bearer fixture-replaced');
        requests.push(JSON.parse(options.body));
        return Response.json({result:'created',appeal_id:randomUUID()});
      });
      Object.assign(process.env,{NODE_ENV:'production',TARIFNIK_API_URL:apiUrl,TARIFNIK_UTM_CAMPAIGN:'test',
        LEAD_INTAKE_V2:'true',LEAD_PROCESSING_V2:'true',LEAD_TRANSFER_V2:'true'});
      const {initializeLeadFlow}=require('../apps/api/dist/lead-launch.js');
      process.env.TARIFNIK_API_URL='https://invalid.example/api/v3.0/appeal/create';
      await assert.rejects(initializeLeadFlow(db));
      process.env.TARIFNIK_API_URL=apiUrl;
      await initializeLeadFlow(db);
      const queue=[];
      const currentApi=new PublicLeadsController(db,{enqueueTracked:async id=>queue.push(id)},{create:assert.fail});
      const recheck=async()=>checks.check({address:item.check.address,suggestion:item.check.response.suggestion,addressSession});
      const proofBefore=await recheck();
      const sample={...body,submissionKey:randomUUID(),phone:'79990000655',addressCheckId:proofBefore.checkId,addressProof:proofBefore.addressProof};
      const sampleId=(await currentApi.create(sample,{})).id;
      assert.equal((await row(sampleId)).launchWindow,'PARTNER_TEST');
      process.env.TARIFNIK_UTM_CAMPAIGN='fixture-live';
      const [launchA,launchB]=await Promise.all([initializeLeadFlow(db),initializeLeadFlow(db)]);
      assert.ok(launchA && +launchA===+launchB);
      assert.equal(+(await initializeLeadFlow(db)),+launchA);
      assert.equal((await currentApi.create(sample,{})).id,sampleId);
      assert.deepEqual(queue,[sampleId],'replay across launch must not enqueue a stale decision');
      assert.ok((await checksV2.run(sampleId,1,time)).skipped);
      assert.ok(!(await checksV2.due(clock)).some(r=>r.id===sampleId));
      assert.ok(!(await delivery.due(clock)).some(r=>r.id===sampleId));
      await assert.rejects(currentApi.create({...sample,submissionKey:randomUUID()},{}),e=>e.getStatus()===400);
      await assert.rejects(currentApi.create({...sample,placement:undefined,addressSession:undefined,addressProof:undefined},{}));
      const proofAfter=await recheck();
      const actual={...sample,submissionKey:randomUUID(),addressCheckId:proofAfter.checkId,addressProof:proofAfter.addressProof};
      const firstLive=await currentApi.create(actual,{});
      const liveRow=await row(firstLive.id);
      assert.equal(liveRow.launchWindow,'LIVE');
      assert.ok(liveRow.createdAt>=launchA);
      assert.notEqual(liveRow.intakeGroupId,(await row(sampleId)).intakeGroupId);
      clock=new Date(Date.now()+1000);
      await checksV2.run(firstLive.id,1,time);
      await delivery.run(firstLive.id,1,time);
      assert.equal((await row(firstLive.id)).groupOutcome,'delivered');
      assert.equal(requests.length,1);
      assert.equal(requests[0].utm_campaign,'fixture-live');
      assert.deepEqual((await readLeadJournal(db,filters)).items.map(l=>l.id),[firstLive.id]);
      assert.equal((await searchTelegram(db,{query:liveRow.phone})).count,1);
      assert.equal((await journalApi.journalDetail(firstLive.id)).recipient,'tarifnik');
      const {unzipSync}=require('../apps/api/node_modules/fflate');
      const sheet=Buffer.from(unzipSync(await exportLeadJournal(db,filters))['xl/worksheets/sheet1.xml']).toString();
      assert.match(sheet,/Принял Тарифник/);
      assert.doesNotMatch(sheet,/Принял имитатор/);
      assert.equal((await review.card(loser.id)).commands.length,0);
      const {LeadDeliveryService}=require('../apps/api/dist/lead-delivery.service.js');
      process.env.REDIS_URL='';
      assert.equal((await new LeadDeliveryService(db,{},delivery).process('c',1)).skipped,true);
      assert.equal(requests.length,1);
      process.env.TARIFNIK_UTM_CAMPAIGN='test';
      await assert.rejects(initializeLeadFlow(db));
      if (process.env.LEAD_QA_XLSX) require('node:fs').writeFileSync(process.env.LEAD_QA_XLSX, bytes);
    } finally {
      await db.onModuleDestroy();
    }
  },
);
