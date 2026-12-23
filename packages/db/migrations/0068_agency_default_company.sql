-- Every agency has a default company (86-agency-first-company, AD-106).
-- Agencies with companies and no default: the oldest active one, or the oldest when none is active.
UPDATE "companies" c SET "is_default" = true
FROM (
  SELECT DISTINCT ON ("agency_id") "id"
  FROM "companies"
  WHERE "agency_id" NOT IN (SELECT "agency_id" FROM "companies" WHERE "is_default")
  ORDER BY "agency_id", ("status" = 'active') DESC, "created_at", "id"
) f
WHERE c."id" = f."id";--> statement-breakpoint
-- Agencies with no company at all (made in the panel before this change): one with their name,
-- whatever their limit of companies.
WITH made AS (
  INSERT INTO "companies" ("agency_id", "name", "is_default")
  SELECT a."id", a."name", true FROM "agencies" a
  WHERE NOT EXISTS (SELECT 1 FROM "companies" c WHERE c."agency_id" = a."id")
  RETURNING "id", "agency_id", "name"
)
INSERT INTO "audit_log" ("agency_id", "company_id", "actor_name", "action", "target_type", "target_id", "detail")
SELECT "agency_id", "id", 'SuperBaileys', 'company.created', 'company', "id", jsonb_build_object('name', "name") FROM made;
