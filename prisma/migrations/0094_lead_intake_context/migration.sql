-- Historical leads and checks have no inferred source or processing metadata.
ALTER TABLE "AddressCheck"
  ADD COLUMN "completedAt" TIMESTAMP(3),
  ADD COLUMN "checkKind" TEXT,
  ADD COLUMN "sessionHash" TEXT,
  ADD COLUMN "houseKey" TEXT,
  ADD COLUMN "reuseHash" TEXT,
  ADD COLUMN "sourceContext" JSONB;

ALTER TABLE "Lead"
  ADD COLUMN "intakeType" TEXT,
  ADD COLUMN "intakeCategory" TEXT,
  ADD COLUMN "intakeVersion" INTEGER,
  ADD COLUMN "placement" TEXT,
  ADD COLUMN "interestSnapshot" JSONB,
  ADD COLUMN "launchWindow" TEXT;

ALTER TABLE "LeadDecisionEvent"
  ADD COLUMN "ruleVersion" INTEGER,
  ADD COLUMN "reasonCode" TEXT,
  ADD COLUMN "fromStatus" "LeadProcessingStatus",
  ADD COLUMN "toStatus" "LeadProcessingStatus",
  ADD COLUMN "decisionSource" TEXT;

CREATE INDEX "AddressCheck_siteId_checkKind_completedAt_idx"
  ON "AddressCheck" ("siteId", "checkKind", "completedAt");
CREATE INDEX "Lead_siteId_phone_deliveryConfirmedAt_idx"
  ON "Lead" ("siteId", "phone", "deliveryConfirmedAt");
