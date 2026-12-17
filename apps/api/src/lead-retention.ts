import { Prisma } from '../generated';

type Tx = Prisma.TransactionClient;
const dayMs = 86_400_000;
export const LEAD_DAYS = 366;
export const leadCutoff = (now: Date) => new Date(+now - LEAD_DAYS * dayMs);

// Live facts are read directly by LeadCalendarTotals. Check the already sealed part
// independently before adding another batch, including a partial Moscow day.
export async function verifyArchivedDays(tx: Tx, now: Date) {
  // Match independent daily dimensions. The unique count is sealed for each
  // grain separately when the final live occurrence leaves that grain.
  await tx.$executeRaw`
    CREATE TEMP TABLE dr_archive_check ON COMMIT DROP AS
    WITH axes AS (
      SELECT "siteId","window",day,axis,sum(received) AS n,sum(accepted) AS ok
      FROM "LeadArchiveMetric" WHERE axis NOT IN ('coverage','unique') GROUP BY 1,2,3,4
    ), days AS (
      SELECT "siteId","window",day,min(n) AS n,min(ok) AS ok,
        count(*)=12 AND min(n)=max(n) AND min(ok)=max(ok)
          AND min(ok)>=0 AND min(n)>=min(ok) AS valid
      FROM axes GROUP BY 1,2,3
    ), totals AS (
      SELECT "siteId","window",g AS grain,date_trunc(g,day::timestamp)::date AS start,
        sum(n)::int AS n,sum(ok)::int AS ok,bool_and(valid) AS valid
      FROM days CROSS JOIN unnest(ARRAY['day','week','month','quarter','year']) g GROUP BY 1,2,3,4
    )
    SELECT "siteId","window",grain,start,t.n,t.ok,u.phones,
      coalesce(t.valid AND u.phones BETWEEN 0 AND t.n,false) AS verified,
      t.n IS DISTINCT FROM p.received OR t.ok IS DISTINCT FROM p.accepted OR
        u.phones IS DISTINCT FROM p.phones AS mismatch
    FROM totals t FULL JOIN "LeadArchivePeriod" p USING ("siteId","window",grain,start)
    FULL JOIN (SELECT "siteId","window",bucket AS grain,day AS start,received AS phones
      FROM "LeadArchiveMetric" WHERE axis='unique') u USING ("siteId","window",grain,start)`;
  await tx.$executeRaw`
    WITH repair AS (
      INSERT INTO "LeadArchivePeriod" ("siteId","window",grain,start,received,accepted,phones)
      SELECT "siteId","window",grain,start,n,ok,phones FROM dr_archive_check WHERE verified AND mismatch
      ON CONFLICT ("siteId","window",grain,start) DO UPDATE SET
        received=excluded.received,accepted=excluded.accepted,phones=excluded.phones
      RETURNING "siteId",start,received
    )
    INSERT INTO "LeadRetentionAudit" ("siteId",day,reason,affected,"createdAt")
      SELECT "siteId",start,'REPAIRED',received,${now} FROM repair`;
  await tx.$executeRaw`
    CREATE TEMP TABLE dr_held_days ON COMMIT DROP AS
    SELECT DISTINCT s."siteId" AS site,s."window" AS scope,s.day
    FROM "LeadCalendarSource" s JOIN dr_archive_check c
      ON c."siteId"=s."siteId" AND c."window"=s."window"
      AND date_trunc(c.grain,s.day::timestamp)::date=c.start
    WHERE NOT c.verified AND (c.grain='day' OR c.phones IS NULL OR c.phones<0 OR c.phones>c.n
      OR NOT EXISTS (SELECT 1 FROM dr_archive_check d WHERE d."siteId"=c."siteId"
        AND d."window"=c."window" AND d.grain='day' AND NOT d.verified
        AND date_trunc(c.grain,d.start::timestamp)::date=c.start))`;
}

export async function retentionBatch(tx: Tx, now: Date, limit: number) {
  const cutoff = leadCutoff(now);
  const forced = new Date(+cutoff - 7 * dayMs);
  await verifyArchivedDays(tx, now);
  await tx.$executeRaw`
    INSERT INTO "LeadRetentionAudit" ("siteId",day,reason,affected,"createdAt")
    SELECT h.site,h.day,'DEFERRED',count(*)::int,${now}
    FROM dr_held_days h JOIN "LeadCalendarSource" s ON s."siteId"=h.site AND s."window"=h.scope AND s.day=h.day
    JOIN "Lead" l ON l.id=s.id
    WHERE l."createdAt"<=${cutoff} AND l."createdAt">${forced}
      AND NOT EXISTS(SELECT 1 FROM "LeadRetentionAudit" a WHERE a."siteId"=h.site AND a.day=h.day
        AND a.reason='DEFERRED' AND a."createdAt">${new Date(+now-dayMs)})
    GROUP BY h.site,h.day`;
  await tx.$executeRaw`
    INSERT INTO "IntegrationIncident" (id,direction,level,"openedAt")
    SELECT gen_random_uuid()::text,'retention','critical',${now}
    WHERE EXISTS(SELECT 1 FROM dr_held_days h JOIN "LeadCalendarSource" s
      ON s."siteId"=h.site AND s."window"=h.scope AND s.day=h.day JOIN "Lead" l USING(id)
      WHERE l."createdAt"<=${cutoff})
    AND NOT EXISTS(SELECT 1 FROM "IntegrationIncident" WHERE direction='retention' AND "closedAt" IS NULL)`;
  await tx.$executeRaw`
    UPDATE "IntegrationIncident" SET "closedAt"=${now} WHERE direction='retention' AND "closedAt" IS NULL
      AND NOT EXISTS(SELECT 1 FROM dr_held_days)
      AND NOT EXISTS(SELECT 1 FROM "LeadArchivePeriod" WHERE incomplete)`;
  return tx.$queryRaw<{id:string}[]>`
    SELECT l.id FROM "Lead" l
    LEFT JOIN dr_held_days h ON h.site=l."siteId" AND h.scope=coalesce(l."launchWindow",'LEGACY')
      AND h.day=(l."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Moscow')::date
    WHERE l."createdAt"<=${cutoff} AND (h.site IS NULL OR l."createdAt"<=${forced})
    ORDER BY l."createdAt",l.id LIMIT ${limit} FOR UPDATE OF l`;
}

export async function archiveBeforeDelete(tx: Tx, ids: string[], now: Date) {
  if (!ids.length) return;
  // A phone contributes once per calendar window, on deletion of its LAST
  // occurrence. Other occurrences in the same or a future batch still count live.
  await tx.$executeRaw`
    WITH source AS MATERIALIZED (
      SELECT s.*, g AS grain, date_trunc(g,s.day::timestamp)::date AS start
      FROM "LeadCalendarSource" s CROSS JOIN unnest(ARRAY['day','week','month','quarter','year']) g
      WHERE s.id IN (${Prisma.join(ids)})
    ), pending AS (
      SELECT DISTINCT s."siteId",s."window",s.normalized,g AS grain,date_trunc(g,s.day::timestamp)::date AS start
      FROM "LeadCalendarSource" s CROSS JOIN unnest(ARRAY['day','week','month','quarter','year']) g
      WHERE s.id NOT IN (${Prisma.join(ids)}) AND s.normalized IN (SELECT normalized FROM source)
    ), delta AS (
    SELECT b."siteId",b."window",b.grain,b.start,count(*)::int AS received,count(*) FILTER(WHERE b.accepted)::int AS accepted,
      count(DISTINCT b.normalized) FILTER(WHERE p.normalized IS NULL)::int AS phones,bool_or(h.site IS NOT NULL) AS incomplete
    FROM source b LEFT JOIN pending p USING ("siteId","window",normalized,grain,start)
    LEFT JOIN dr_held_days h ON h.site=b."siteId" AND h.scope=b."window" AND h.day=b.day
    GROUP BY 1,2,3,4
    ), seal AS (
      INSERT INTO "LeadArchiveMetric" AS m ("siteId","window",day,axis,bucket,received,accepted)
      SELECT "siteId","window",start,'unique',grain,phones,0 FROM delta
      ON CONFLICT ("siteId","window",day,axis,bucket) DO UPDATE SET received=m.received+excluded.received
    )
    INSERT INTO "LeadArchivePeriod" AS old ("siteId","window",grain,start,received,accepted,phones,incomplete)
    SELECT * FROM delta
    ON CONFLICT ("siteId","window",grain,start) DO UPDATE SET
      received=old.received+excluded.received, accepted=old.accepted+excluded.accepted,
      phones=old.phones+excluded.phones, incomplete=old.incomplete OR excluded.incomplete`;

  // Never store applicant identifiers, free text, URLs, query strings, or arbitrary UTM values.
  await tx.$executeRaw`
    INSERT INTO "LeadArchiveMetric" AS old ("siteId","window",day,axis,bucket,received,accepted)
    SELECT s."siteId",s."window",s.day,m.axis,coalesce(m.bucket,'other'),count(*)::int,
      count(*) FILTER(WHERE s.accepted)::int
    FROM "LeadCalendarSource" s JOIN "Lead" l ON s.id=l.id
    CROSS JOIN LATERAL (VALUES
      ('city',l."cityId"),('tariff',l."tariffId"),('page',l."pageId"),
      ('form',CASE WHEN l."formName" IN ('address-result-dialog','movix-order','callback-dialog','home-connection-help','address-form') THEN l."formName" END),
      ('type',CASE WHEN l."intakeVersion"=2 THEN l."intakeType" END),
      ('placement',CASE WHEN l."intakeVersion"=2 THEN l.placement END),
      ('source',CASE
        WHEN lower(l."attributionSnapshot"#>>'{firstTouch,utm,utm_medium}') IN ('cpc','ppc','paid') THEN 'advertising'
        WHEN lower(l."attributionSnapshot"#>>'{firstTouch,utm,utm_source}') IN ('google','yandex','vk','telegram')
          THEN lower(l."attributionSnapshot"#>>'{firstTouch,utm,utm_source}')
        WHEN l."attributionSnapshot"#>>'{firstTouch,referrer}' IS NOT NULL THEN 'referral'
        WHEN l."attributionSnapshot"->>'capture'='browser_session' THEN 'direct' END),
      ('outcome',l."processingStatus"::text),
      ('reason',CASE WHEN l."intakeVersion"=2 THEN l."groupOutcome" END),
      ('confirmation',CASE WHEN s.accepted THEN l."externalStatus" END),
      ('attempts',(SELECT count(*)::text FROM "LeadDeliveryAttempt" a WHERE a."leadId"=l.id AND a.channel='API')),
      ('duration',CASE WHEN l."groupEndedAt" IS NULL THEN 'open'
         WHEN l."groupEndedAt"-l."createdAt"<interval '1 minute' THEN 'under_1m'
         WHEN l."groupEndedAt"-l."createdAt"<interval '1 hour' THEN 'under_1h' ELSE 'over_1h' END)
    ) AS m(axis,bucket)
    WHERE s.id IN (${Prisma.join(ids)}) GROUP BY 1,2,3,4,5
    ON CONFLICT ("siteId","window",day,axis,bucket) DO UPDATE SET
      received=old.received+excluded.received, accepted=old.accepted+excluded.accepted`;

  await tx.$executeRaw`
    INSERT INTO "LeadRetentionAudit" ("siteId",day,reason,affected,"createdAt")
    SELECT h.site,h.day,'INCOMPLETE',count(*)::int,${now}
    FROM dr_held_days h JOIN "LeadCalendarSource" s ON h.site=s."siteId" AND h.scope=s."window" AND h.day=s.day
    WHERE s.id IN (${Prisma.join(ids)}) GROUP BY 1,2`;
}

export async function archiveHouseChecks(tx: Tx, cutoff: Date) {
  // Retain only the last user result per Moscow day, session and house.
  await tx.$executeRaw`
    WITH checks AS (
      SELECT a."siteId",a.status,a."createdAt",a.id,
        (a."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Moscow')::date AS day,
        row_number() OVER (PARTITION BY a."siteId",a."sessionHash",a."houseKey",
          (a."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Moscow')::date
          ORDER BY a."createdAt" DESC,a.id DESC) AS priority
      FROM "AddressCheck" a
      WHERE a."checkKind"='USER' AND a."sessionHash" IS NOT NULL AND a."houseKey" IS NOT NULL
    )
    INSERT INTO "LeadArchiveMetric" AS old ("siteId","window",day,axis,bucket,received,accepted)
    SELECT "siteId",'USER',day,'coverage',status::text,count(*)::int,
      count(*) FILTER(WHERE status='AVAILABLE')::int FROM checks c
    WHERE priority=1 AND "createdAt"<=${cutoff} AND NOT EXISTS (SELECT 1 FROM "Lead" WHERE "addressCheckId"=c.id)
    GROUP BY 1,3,5
    ON CONFLICT ("siteId","window",day,axis,bucket) DO UPDATE SET
      received=old.received+excluded.received, accepted=old.accepted+excluded.accepted`;
}

export async function retentionBoundary(tx: Tx, now: Date) {
  const cutoff = leadCutoff(now);
  const forced = new Date(+cutoff - 7 * dayMs);
  await tx.$executeRaw`
    INSERT INTO "LeadRetentionState" ("siteId","clearedBefore","verifiedAt",held)
    SELECT c.id,coalesce(min(l."createdAt"),${cutoff}::timestamp),${now},
      count(h.site) FILTER(WHERE l."createdAt">${forced})::int
    FROM "Site" c LEFT JOIN "Lead" l ON l."siteId"=c.id AND l."createdAt"<=${cutoff}
    LEFT JOIN dr_held_days h ON h.site=l."siteId" AND h.scope=coalesce(l."launchWindow",'LEGACY')
      AND h.day=(l."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Moscow')::date
    GROUP BY c.id
    ON CONFLICT ("siteId") DO UPDATE SET "clearedBefore"=excluded."clearedBefore",
      "verifiedAt"=excluded."verifiedAt",held=excluded.held`;
}
