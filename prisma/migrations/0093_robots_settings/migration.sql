CREATE TABLE "RobotsSettings" (
  "siteId" TEXT PRIMARY KEY REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "draftText" TEXT NOT NULL,
  "draftRevision" INTEGER NOT NULL,
  "publishedOrigin" TEXT,
  "publishedFile" TEXT,
  "publishedDigest" TEXT,
  "lastOperationId" TEXT,
  "pendingId" TEXT,
  "pendingOrigin" TEXT,
  "pendingBase" TEXT,
  "pendingFile" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RobotsSettings_pending" CHECK (num_nonnulls("pendingId", "pendingOrigin", "pendingBase", "pendingFile") IN (0, 4)),
  CONSTRAINT "RobotsSettings_confirmed" CHECK (num_nonnulls("publishedOrigin", "publishedFile", "publishedDigest") IN (0, 3))
);
