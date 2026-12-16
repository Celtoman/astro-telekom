BEGIN;
CREATE TABLE "IntegrationState" (
  "key" TEXT PRIMARY KEY, "data" JSONB NOT NULL, "revision" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "IntegrationIncident" (
  "id" TEXT PRIMARY KEY, "direction" TEXT NOT NULL, "level" TEXT NOT NULL,
  "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "closedAt" TIMESTAMP(3)
);
CREATE INDEX "IntegrationIncident_direction_closedAt_idx" ON "IntegrationIncident"("direction","closedAt");
CREATE TABLE "IntegrationUsage" (
  "at" TIMESTAMP(3) PRIMARY KEY, "balance" DOUBLE PRECISION, "used" INTEGER, "remaining" INTEGER
);
CREATE TABLE "IntegrationDaily" (
  "day" DATE PRIMARY KEY, "spent" DOUBLE PRECISION, "balance" DOUBLE PRECISION, "used" INTEGER,
  "remaining" INTEGER, "complete" BOOLEAN NOT NULL
);
COMMIT;
