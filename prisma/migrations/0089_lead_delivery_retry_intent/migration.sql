-- Historical delivery failures have no proof that an external POST was rejected.
-- Leave them without a retry authorization.
ALTER TABLE "Lead"
    ADD COLUMN "deliveryNextAttempt" INTEGER,
    ADD COLUMN "deliveryNextRetryNumber" INTEGER,
    ADD COLUMN "deliveryDueAt" TIMESTAMP(3),
    ADD COLUMN "deliveryRetryBasis" TEXT,
    ADD CONSTRAINT "Lead_delivery_retry_intent_check" CHECK (
        num_nonnulls("deliveryNextAttempt", "deliveryNextRetryNumber", "deliveryDueAt", "deliveryRetryBasis") = 0
        OR (
            num_nonnulls("deliveryNextAttempt", "deliveryNextRetryNumber", "deliveryDueAt", "deliveryRetryBasis") = 4
            AND "deliveryNextAttempt" > 0
            AND "deliveryNextRetryNumber" BETWEEN 1 AND 3
            AND "deliveryRetryBasis" IN ('PRE_CONNECT_FAILURE', 'OPERATOR_VERIFIED_ABSENT')
        )
    );

CREATE INDEX "Lead_processingStatus_deliveryDueAt_id_idx"
    ON "Lead" ("processingStatus", "deliveryDueAt", "id");
