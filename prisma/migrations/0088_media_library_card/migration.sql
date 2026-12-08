ALTER TABLE "MediaAsset"
    ADD COLUMN "originalFilename" TEXT,
    ADD COLUMN "title" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "caption" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "defaultAlt" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "metadataRevision" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "staticPublication" JSONB;

-- Older labels can be generated from a checksum. The original upload name is unknown.
UPDATE "MediaAsset" SET "title" = "filename";
