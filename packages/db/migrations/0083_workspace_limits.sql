ALTER TABLE "companies" ADD COLUMN "limits" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Hand-written from here (118-workspaces-only S2): each workspace gets the limits of numbers and
-- people its organization had. Personal shows no limits, so it gets none it could not take off.
CREATE FUNCTION limits_of_agency(agency uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT coalesce(jsonb_object_agg(l.key, l.value), '{}')
    FROM agencies a CROSS JOIN LATERAL jsonb_each(a.limits) l
    WHERE a.id = agency AND l.key IN ('numbers', 'users')
      AND NOT EXISTS (SELECT 1 FROM instance_settings WHERE id = 1 AND mode = 'individual')
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION limits_of_agency(uuid) FROM PUBLIC;
--> statement-breakpoint
UPDATE "companies" SET "limits" = limits_of_agency("agency_id");
--> statement-breakpoint
-- The same for one made later in an organization that had limits, by v0.1.0 too.
CREATE FUNCTION companies_first_limits() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
BEGIN
  IF NEW.limits = '{}' THEN NEW.limits := limits_of_agency(NEW.agency_id); END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION companies_first_limits() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER companies_first_limits BEFORE INSERT ON companies
  FOR EACH ROW EXECUTE FUNCTION companies_first_limits();
