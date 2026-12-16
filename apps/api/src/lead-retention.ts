import { Prisma } from '../generated';

type Tx = Prisma.TransactionClient;
const dayMs = 86_400_000;
export const LEAD_DAYS = 366;
export const leadCutoff = (now: Date) => new Date(+now - LEAD_DAYS * dayMs);

// Live facts are read directly by LeadCalendarTotals. Check the already sealed part
// independently before adding another batch, including a partial Moscow day.
export async function verifyArchivedDays(tx: Tx, now: Date) {
  await tx.$executeRaw`
    WITH evidence AS (
      SELECT "siteId","window",day,
        sum(received) FILTER(WHERE axis='city') AS cities,
        sum(accepted) FILTER(WHERE axis='city') AS successes,
        sum(received) FILTER(WHERE axis='outcome') AS outcomes,
        sum(accepted) FILTER(WHERE axis='outcome') AS delivered
      FROM "LeadArchiveMetric" WHERE axis IN ('city','outcome') GROUP BY 1,2,3
    ), repair AS (
      UPDATE "LeadArchivePeriod" p SET received=e.cities::int, accepted=e.successes::int
      FROM evidence e WHERE p.grain='day' AND p."siteId"=e."siteId" AND p."window"=e."window" AND p.start=e.day
        AND e.cities=e.outcomes AND e.successes=e.delivered AND e.cities>=p.phones
        AND (p.received<>e.cities OR p.accepted<>e.successes)
      RETURNING p."siteId",p.start,p.received
    )
    INSERT INTO "LeadRetentionAudit" ("siteId",day,reason,affected,"createdAt")
      SELECT "siteId",start,'REPAIRED',received,${now} FROM repair`;
  await tx.$executeRaw`
    CREATE TEMP TABLE dr_held_days ON COMMIT DROP AS
    WITH evidence AS (
      SELECT "siteId","window",day,
        sum(received) FILTER(WHERE axis='city') AS cities,
        sum(accepted) FILTER(WHERE axis='city') AS successes,
        sum(received) FILTER(WHERE axis='outcome') AS outcomes,
        sum(accepted) FILTER(WHERE axis='outcome') AS delivered
      FROM "LeadArchiveMetric" WHERE axis IN ('city','outcome') GROUP BY 1,2,3
    )
    SELECT coalesce(p."siteId",e."siteId") AS site, coalesce(p."window",e."window") AS scope,
           coalesce(p.start,e.day) AS day
    FROM (SELECT * FROM "LeadArchivePeriod" WHERE grain='day') p
    FULL JOIN evidence e ON e."siteId"=p."siteId" AND e."window"=p."window" AND e.day=p.start
    WHERE p.received IS DISTINCT FROM e.cities OR p.received IS DISTINCT FROM e.outcomes
      OR p.accepted IS DISTINCT FROM e.successes OR p.accepted IS DISTINCT FROM e.delivered
      OR p.phones>p.received OR p.phones<0`;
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
    )
    INSERT INTO "LeadArchivePeriod" AS old ("siteId","window",grain,start,received,accepted,phones,incomplete)
    SELECT b."siteId",b."window",b.grain,b.start,count(*)::int,count(*) FILTER(WHERE b.accepted)::int,
      count(DISTINCT b.normalized) FILTER(WHERE p.normalized IS NULL)::int,bool_or(h.site IS NOT NULL)
    FROM source b LEFT JOIN pending p USING ("siteId","window",normalized,grain,start)
    LEFT JOIN dr_held_days h ON h.site=b."siteId" AND h.scope=b."window" AND h.day=b.day
    GROUP BY 1,2,3,4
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
