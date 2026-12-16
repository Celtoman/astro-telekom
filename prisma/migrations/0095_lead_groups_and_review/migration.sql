-- No historical submission gains a review or a delivery authorization.
ALTER TABLE "Lead"
  ADD COLUMN "intakeGroupId" TEXT,
  ADD COLUMN "groupVersion" INTEGER,
  ADD COLUMN "groupOutcome" TEXT,
  ADD COLUMN "variantKey" TEXT,
  ADD COLUMN "activeVariantKey" TEXT,
  ADD COLUMN "repeatCount" INTEGER,
  ADD COLUMN "lastRepeatAt" TIMESTAMP(3),
  ADD COLUMN "partnerAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "groupEndedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Lead_activeVariantKey_key" ON "Lead" ("activeVariantKey");
CREATE UNIQUE INDEX "Lead_intakeGroupId_groupVersion_key" ON "Lead" ("intakeGroupId", "groupVersion");
CREATE INDEX "Lead_siteId_phone_launchWindow_groupEndedAt_idx"
  ON "Lead" ("siteId", "phone", "launchWindow", "groupEndedAt");

ALTER TABLE "Lead"
  ADD COLUMN "checkRevision" INTEGER,
  ADD COLUMN "checkDueAt" TIMESTAMP(3),
  ADD COLUMN "contractAttempt" INTEGER,
  ADD COLUMN "profileIssue" TEXT,
  ADD COLUMN "routingReasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "allowedCommands" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "manualCheckStage" TEXT,
  ADD COLUMN "checkLeaseKey" TEXT,
  ADD COLUMN "recheckHouse" BOOLEAN,
  ADD COLUMN "bypassPhoneCache" BOOLEAN;

ALTER TABLE "LeadDecisionEvent" ADD COLUMN "commandKey" TEXT;
CREATE UNIQUE INDEX "LeadDecisionEvent_commandKey_key" ON "LeadDecisionEvent" ("commandKey");
CREATE INDEX "Lead_groupOutcome_checkDueAt_idx" ON "Lead" ("groupOutcome","checkDueAt");
CREATE INDEX "Lead_profileIssue_groupOutcome_idx" ON "Lead" ("profileIssue","groupOutcome");

ALTER TABLE "Lead"
  ADD COLUMN "deliveryReadyAt" TIMESTAMP(3),
  ADD COLUMN "manualAttemptAt" TIMESTAMP(3),
  ADD COLUMN "addressRefusedAt" TIMESTAMP(3);

CREATE TABLE "LeadChannel" (
  "siteId" TEXT PRIMARY KEY,
  "state" JSONB NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "lease" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "incidentId" TEXT,
  "incidentAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL
);

-- Keep the existing all-or-none invariant. Only v2 may request the new kinds.
ALTER TABLE "Lead" DROP CONSTRAINT "Lead_delivery_retry_intent_check",
  ADD CONSTRAINT "Lead_delivery_retry_intent_check" CHECK (
    num_nonnulls("deliveryNextAttempt","deliveryNextRetryNumber","deliveryDueAt","deliveryRetryBasis") = 0 OR
    (num_nonnulls("deliveryNextAttempt","deliveryNextRetryNumber","deliveryDueAt","deliveryRetryBasis") = 4
      AND "deliveryNextAttempt" > 0 AND "deliveryNextRetryNumber" BETWEEN 1 AND 3
      AND (("intakeVersion" IS DISTINCT FROM 2 AND (
        "deliveryRetryBasis" IN ('OPERATOR_VERIFIED_ABSENT','PRE_CONNECT_FAILURE')
        OR ("deliveryRetryBasis"='MANUAL_FIRST_SEND' AND "deliveryNextAttempt"=1
          AND "deliveryNextRetryNumber"=1 AND "duplicateReviewStartedAt" IS NOT NULL)))
        OR ("intakeVersion" IS NOT DISTINCT FROM 2 AND "deliveryRetryBasis" IN
          ('V2_AUTO','V2_RETRY','V2_APPROVED','V2_MANUAL')))));
