CREATE TABLE "LeadArchivePeriod" (
  "siteId" text NOT NULL, "window" text NOT NULL, grain text NOT NULL, start date NOT NULL,
  received integer NOT NULL, accepted integer NOT NULL, phones integer NOT NULL,
  incomplete boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("siteId","window",grain,start)
);
CREATE TABLE "LeadArchiveMetric" (
  "siteId" text NOT NULL, "window" text NOT NULL, day date NOT NULL, axis text NOT NULL,
  bucket text NOT NULL, received integer NOT NULL, accepted integer NOT NULL,
  PRIMARY KEY ("siteId","window",day,axis,bucket)
);
CREATE TABLE "LeadRetentionState" (
  "siteId" text PRIMARY KEY, "clearedBefore" timestamp(3) NOT NULL, "verifiedAt" timestamp(3) NOT NULL,
  held integer NOT NULL DEFAULT 0
);
CREATE TABLE "LeadRetentionAudit" (
  id serial PRIMARY KEY, "siteId" text NOT NULL, day date NOT NULL, reason text NOT NULL,
  affected integer NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "LeadRetentionAudit_siteId_createdAt_idx" ON "LeadRetentionAudit" ("siteId","createdAt");

-- Compute mutable facts from live rows, so a late receipt affects the original date immediately.
-- This internal view is never exposed by the public API.
CREATE VIEW "LeadCalendarSource" AS
SELECT id, "siteId", coalesce("launchWindow",'LEGACY') AS "window",
       ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Moscow')::date AS day,
       regexp_replace(regexp_replace(phone,'[^0-9]','','g'),'^8(?=[0-9]{10}$)','7') AS normalized,
       coalesce("processingStatus"='DELIVERED' AND
         (("externalStatus"='operator_verified' AND "deliveryConfirmedAt" IS NOT NULL)
          OR ("externalStatus" IN ('created','created_duplicate','operator_verified')
              AND nullif(trim("externalLeadId"),'') IS NOT NULL)), false) AS accepted
FROM "Lead";

CREATE VIEW "LeadCalendarTotals" AS
WITH current_counts AS (
  SELECT "siteId","window",g AS grain,date_trunc(g,day::timestamp)::date AS start,
    count(*) AS received, count(*) FILTER (WHERE accepted) AS accepted,
    count(DISTINCT normalized) AS phones, false AS incomplete
  FROM "LeadCalendarSource" CROSS JOIN unnest(ARRAY['day','week','month','quarter','year']) g
  GROUP BY 1,2,3,4
), combined AS (
  SELECT * FROM current_counts UNION ALL
  SELECT "siteId","window",grain,start,received,accepted,phones,incomplete FROM "LeadArchivePeriod"
)
SELECT "siteId","window",grain,start,sum(received)::int AS received,sum(accepted)::int AS accepted,
       CASE WHEN bool_or(incomplete) THEN NULL ELSE sum(phones)::int END AS phones, bool_or(incomplete) AS incomplete
FROM combined GROUP BY 1,2,3,4;
