ALTER TABLE "MediaAsset"
    ADD COLUMN "filename" TEXT,
    ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'other';

UPDATE "MediaAsset"
SET "filename" = 'Изображение ' || left("sha256", 12) || '.' || split_part("originalKey", '.', 2);

ALTER TABLE "MediaAsset" ALTER COLUMN "filename" SET NOT NULL, ALTER COLUMN "filename" SET DEFAULT 'Изображение';
CREATE INDEX "MediaAsset_siteId_ready_createdAt_id_idx" ON "MediaAsset"("siteId", "ready", "createdAt", "id");
