ALTER TYPE "LeadProcessingStatus" ADD VALUE 'AWAITING_MANUAL_SEND';
ALTER TABLE "Lead"
  ADD COLUMN "duplicateReviewStartedAt" TIMESTAMP(3),
  ADD COLUMN "duplicateReviewBasis" TEXT,
  ADD COLUMN "reviewResolvedAt" TIMESTAMP(3),
  ADD COLUMN "reviewResolution" TEXT,
  ADD COLUMN "deliveryConfirmedAt" TIMESTAMP(3),
  DROP CONSTRAINT "Lead_delivery_retry_intent_check";
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_delivery_retry_intent_check" CHECK (
  num_nonnulls("deliveryNextAttempt","deliveryNextRetryNumber","deliveryDueAt","deliveryRetryBasis") = 0 OR
  (num_nonnulls("deliveryNextAttempt","deliveryNextRetryNumber","deliveryDueAt","deliveryRetryBasis") = 4
   AND "deliveryNextAttempt" > 0 AND "deliveryNextRetryNumber" BETWEEN 1 AND 3
   AND ("deliveryRetryBasis" IN ('OPERATOR_VERIFIED_ABSENT','PRE_CONNECT_FAILURE')
        OR ("deliveryRetryBasis"='MANUAL_FIRST_SEND' AND "deliveryNextAttempt"=1
            AND "deliveryNextRetryNumber"=1 AND "duplicateReviewStartedAt" IS NOT NULL))));

-- Keep an administrative closure until a substantive processing result changes.
-- Updating an unrelated field or recording the same result leaves the decision intact.
CREATE FUNCTION reopen_lead_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."reviewResolvedAt" IS NOT NULL AND
    ROW(NEW."processingStatus", NEW."phoneCheckStatus", NEW."phoneCheckQc", NEW."contractResult"->>'status', NEW."contractResult"->>'active', NEW."commentAnalysisOutcome", NEW."externalStatus", NEW."externalLeadId")
    IS DISTINCT FROM
    ROW(OLD."processingStatus", OLD."phoneCheckStatus", OLD."phoneCheckQc", OLD."contractResult"->>'status', OLD."contractResult"->>'active', OLD."commentAnalysisOutcome", OLD."externalStatus", OLD."externalLeadId")
  THEN
    NEW."reviewResolvedAt" := NULL;
    NEW."reviewResolution" := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reopen_lead_review BEFORE UPDATE ON "Lead" FOR EACH ROW EXECUTE FUNCTION reopen_lead_review();
CREATE INDEX "Lead_siteId_createdAt_id_idx" ON "Lead" ("siteId","createdAt",id);
