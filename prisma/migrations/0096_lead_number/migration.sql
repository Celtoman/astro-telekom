-- One sequence for all forms and cities. Serialise backfill with inserts from older API versions.
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE SEQUENCE "Lead_number_seq" AS integer;
ALTER TABLE "Lead" ADD COLUMN "number" integer;
ALTER SEQUENCE "Lead_number_seq" OWNED BY "Lead"."number";
WITH history AS (
  SELECT id, row_number() OVER (ORDER BY "createdAt", id) AS ordinal FROM "Lead"
)
UPDATE "Lead" l SET "number" = history.ordinal FROM history WHERE l.id = history.id;
SELECT setval('"Lead_number_seq"', coalesce(max("number"), 1), count(*) > 0) FROM "Lead";
ALTER TABLE "Lead" ALTER COLUMN "number" SET DEFAULT nextval('"Lead_number_seq"'),
  ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX "Lead_number_key" ON "Lead"("number");
COMMIT;
