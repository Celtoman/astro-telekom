-- Update working routes only. Exact publication and validation snapshots remain immutable.
BEGIN;
LOCK TABLE "Site", "Page", "SitemapExclusion", "ContentRevision", "AuditEvent" IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE _release_one_route_changes ON COMMIT DROP AS
SELECT p.id, p."siteId", to_jsonb(p) AS previous,
  CASE WHEN p.type = 'COOKIE_POLICY' THEN 'slug' ELSE 'status' END AS field
FROM "Page" p
JOIN "Site" s ON s.id = p."siteId"
JOIN "Provider" provider ON provider.id = s."providerId"
WHERE provider.slug = 'domru' AND p."cityId" IS NULL AND (
  (p.type = 'COOKIE_POLICY' AND p.slug = 'politika-obrabotki-faylov-kuki')
  OR (p.type = 'COVERAGE' AND p.slug = 'karta-pokrytiya-provaydera' AND p.status = 'PUBLISHED')
);

UPDATE "Page" p
SET slug = CASE WHEN change.field = 'slug' THEN 'politika-obrabotki-faylov-cookie' ELSE p.slug END,
    status = CASE WHEN change.field = 'status' THEN 'DRAFT'::"PublishStatus" ELSE p.status END,
    "updatedAt" = CURRENT_TIMESTAMP
FROM _release_one_route_changes change WHERE p.id = change.id;

UPDATE "SitemapExclusion" exclusion
SET path = '/politika-obrabotki-faylov-cookie', "updatedAt" = CURRENT_TIMESTAMP
WHERE exclusion.path = '/politika-obrabotki-faylov-kuki'
  AND EXISTS (
    SELECT 1 FROM _release_one_route_changes change
    WHERE change."siteId" = exclusion."siteId" AND change.field = 'slug'
  );

UPDATE "Site" s
SET "workingRevision" = s."workingRevision" + 1, "updatedAt" = CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM _release_one_route_changes change WHERE change."siteId" = s.id);

INSERT INTO "ContentRevision" (
  id, "siteId", "entityType", "entityId", "entityRevision", "siteRevision",
  action, "previousSnapshot", snapshot, "changedFields", source, "createdAt"
)
SELECT 'r1_routes_revision_' || md5(p.id), p."siteId", 'PAGE', p.id,
  COALESCE((SELECT max(r."entityRevision") FROM "ContentRevision" r WHERE r."entityType" = 'PAGE' AND r."entityId" = p.id), 0) + 1,
  s."workingRevision", 'UPDATE', change.previous, to_jsonb(p), jsonb_build_array(change.field),
  'migration:0085:release-one-routes', CURRENT_TIMESTAMP
FROM _release_one_route_changes change
JOIN "Page" p ON p.id = change.id
JOIN "Site" s ON s.id = p."siteId";

INSERT INTO "AuditEvent" (
  id, "siteId", "siteRevision", "entityType", "entityId", action, "changedFields", changes, source, "createdAt"
)
SELECT 'r1_routes_audit_' || md5(p.id), p."siteId", s."workingRevision", 'PAGE', p.id, 'UPDATE',
  jsonb_build_array(change.field),
  jsonb_build_object(change.field, jsonb_build_object('before', change.previous -> change.field, 'after', to_jsonb(p) -> change.field)),
  'migration:0085:release-one-routes', CURRENT_TIMESTAMP
FROM _release_one_route_changes change
JOIN "Page" p ON p.id = change.id
JOIN "Site" s ON s.id = p."siteId";
COMMIT;
