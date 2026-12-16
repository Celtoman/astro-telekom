CREATE TABLE "TelegramCard" (
  "leadId" TEXT NOT NULL REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "generation" TEXT NOT NULL,
  "messageId" INTEGER, "appliedAt" TIMESTAMP(3), "attempt" INTEGER NOT NULL DEFAULT 0,
  "nextAt" TIMESTAMP(3), "lease" TEXT, "leaseUntil" TIMESTAMP(3), "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("leadId","generation")
);
CREATE INDEX "TelegramCard_updatedAt_idx" ON "TelegramCard"("updatedAt");
