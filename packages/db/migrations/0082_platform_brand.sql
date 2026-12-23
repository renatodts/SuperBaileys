ALTER TABLE "instance_settings" ADD COLUMN "branding" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Hand-written from here (118-workspaces-only S2): the default brand is the platform's, and a domain
-- belongs to a workspace.
-- The brand of an installation's one organization becomes the default. With several, or in Personal,
-- where the panel shows no default, each workspace gets its own copy: no name shows to another's people.
INSERT INTO "instance_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "instance_settings" SET "branding" = (SELECT a."branding" FROM "agencies" a)
WHERE "mode" <> 'individual' AND (SELECT count(*) FROM "agencies") = 1;
--> statement-breakpoint
-- Name and logo go together, so a workspace with either keeps its own pair. A logo without a name
-- showed the product's name, never the workspace's.
UPDATE "companies" c SET "branding" = CASE
    WHEN c."branding" ? 'appName' OR c."branding" ? 'logo'
      THEN (a."branding" - 'appName' - 'logo') || c."branding"
    WHEN a."branding" ? 'logo' AND NOT a."branding" ? 'appName'
      THEN a."branding" || '{"appName": "SuperBaileys"}' || c."branding"
    ELSE a."branding" || c."branding" END
FROM "agencies" a
WHERE a."id" = c."agency_id" AND a."branding" <> '{}'
  AND ((SELECT count(*) FROM "agencies") > 1
    OR (SELECT "mode" FROM "instance_settings" WHERE "id" = 1) = 'individual');
--> statement-breakpoint
-- A registration of a host that is live somewhere else can never finish, and it would refuse the move.
UPDATE "companies" c SET "domain_setup" = nullif(c."domain_setup" - 'claim', '{}')
WHERE lower(c."domain_setup"->'claim'->>'domain') IN (
  SELECT lower("domain") FROM "agencies" WHERE "domain" IS NOT NULL
  UNION SELECT lower("domain") FROM "companies" WHERE "domain" IS NOT NULL);
--> statement-breakpoint
UPDATE "agencies" a SET "domain_setup" = nullif(a."domain_setup" - 'claim', '{}')
WHERE lower(a."domain_setup"->'claim'->>'domain') IN (
  SELECT lower("domain") FROM "agencies" WHERE "domain" IS NOT NULL
  UNION SELECT lower("domain") FROM "companies" WHERE "domain" IS NOT NULL);
--> statement-breakpoint
-- An organization's domain goes to its one active workspace, live and with its last check, unless that
-- one has a domain of its own. Any other waits for the super-admin and opens as before until then.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT a."id", a."domain", a."domain_setup" AS setup, w.id AS workspace
    FROM "agencies" a
    CROSS JOIN LATERAL (
      SELECT (array_agg(c."id"))[1] AS id, count(*) AS n,
        bool_or(c."domain" IS NOT NULL OR c."domain_setup" IS NOT NULL) AS taken
      FROM "companies" c WHERE c."agency_id" = a."id" AND c."status" = 'active'
    ) w
    WHERE a."status" = 'active' AND (a."domain" IS NOT NULL OR a."domain_setup" IS NOT NULL)
      AND w.n = 1 AND NOT w.taken
  LOOP
    BEGIN
      UPDATE "agencies" SET "domain" = NULL, "domain_setup" = NULL WHERE "id" = r."id";
      UPDATE "companies" SET "domain" = r."domain", "domain_setup" = r.setup WHERE "id" = r.workspace;
    EXCEPTION WHEN unique_violation THEN
      BEGIN
        -- somebody else registered the host of an old registration meanwhile: only that one is left out
        UPDATE "agencies" SET "domain" = NULL, "domain_setup" = NULL WHERE "id" = r."id";
        UPDATE "companies" SET "domain" = r."domain", "domain_setup" = nullif(r.setup - 'claim', '{}')
        WHERE "id" = r.workspace;
      EXCEPTION WHEN unique_violation THEN
        NULL; -- it waits for the super-admin: an update never stops for a domain
      END;
    END;
  END LOOP;
END $$;
--> statement-breakpoint
-- A registration that was not finished and has no workspace to go to ends: nothing shows it any more,
-- and it would hold its host for a week.
UPDATE "agencies" SET "domain_setup" = nullif("domain_setup" - 'claim', '{}')
WHERE "domain_setup" ? 'claim';
--> statement-breakpoint
-- The default brand, and in Personal the one workspace, whose brand shows also before signing in.
CREATE FUNCTION default_brand()
  RETURNS TABLE (branding jsonb, agency_id uuid, company_id uuid, company_name text, company_branding jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT s.branding, w.agency_id, w.id, w.name, w.branding
    FROM instance_settings s
    LEFT JOIN LATERAL (
      SELECT c.agency_id, c.id, c.name, c.branding
      FROM companies c JOIN agencies a ON a.id = c.agency_id
      WHERE s.mode = 'individual' AND c.status = 'active' AND a.status = 'active'
      ORDER BY c.created_at, c.id LIMIT 1
    ) w ON true
    WHERE s.id = 1
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION default_brand() FROM PUBLIC;
