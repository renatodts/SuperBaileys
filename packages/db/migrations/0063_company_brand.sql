ALTER TABLE "companies" ADD COLUMN "branding" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "domain" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "domain_setup" jsonb;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "company_id" uuid;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_domain_key" ON "companies" USING btree (lower("domain"));--> statement-breakpoint
-- A company's own brand and domain (78-company-brand, AD-098).
-- One host belongs to one agency or one company: the unique indexes decide inside each table, this
-- trigger between the two. It runs as the owner because the writer may not see the other row, and
-- the lock on the host makes the second of two writers wait for the first.
CREATE FUNCTION panel_domain_unique() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
BEGIN
  IF NEW.domain IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('panel_domain'), hashtext(lower(NEW.domain)));
  IF (TG_TABLE_NAME = 'agencies' AND EXISTS (SELECT 1 FROM companies c WHERE lower(c.domain) = lower(NEW.domain)))
    OR (TG_TABLE_NAME = 'companies' AND EXISTS (SELECT 1 FROM agencies a WHERE lower(a.domain) = lower(NEW.domain)))
  THEN
    RAISE EXCEPTION 'domain in use' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER agencies_panel_domain BEFORE INSERT OR UPDATE OF domain ON agencies
  FOR EACH ROW EXECUTE FUNCTION panel_domain_unique();
--> statement-breakpoint
CREATE TRIGGER companies_panel_domain BEFORE INSERT OR UPDATE OF domain ON companies
  FOR EACH ROW EXECUTE FUNCTION panel_domain_unique();
--> statement-breakpoint
-- Whose panel a host is, whatever its status: an archived company's host must stay pinned to it,
-- never open as a main host. Ids, the company's name and the two brands, nothing else.
CREATE FUNCTION panel_for_host(target_host text)
  RETURNS TABLE (agency_id uuid, company_id uuid, company_name text, company_branding jsonb, agency_branding jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT a.id, c.id, c.name, c.branding, a.branding
    FROM companies c JOIN agencies a ON a.id = c.agency_id
    WHERE lower(c.domain) = lower(target_host)
    UNION ALL
    SELECT a.id, NULL::uuid, NULL::text, NULL::jsonb, a.branding
    FROM agencies a WHERE lower(a.domain) = lower(target_host)
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION panel_for_host(text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION panel_for_company(target uuid)
  RETURNS TABLE (agency_id uuid, company_id uuid, company_name text, company_branding jsonb, agency_branding jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT a.id, c.id, c.name, c.branding, a.branding
    FROM companies c JOIN agencies a ON a.id = c.agency_id WHERE c.id = target
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION panel_for_company(uuid) FROM PUBLIC;
--> statement-breakpoint
-- The version before this one still asks this while it runs, or after a rollback: there a company's
-- host pins to its agency instead of opening as a main host.
CREATE OR REPLACE FUNCTION branding_for_host(target_host text)
  RETURNS TABLE (agency_id uuid, branding jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$ SELECT h.agency_id, h.agency_branding FROM panel_for_host(target_host) h $fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tls_allowed_for_host(target_host text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$ SELECT EXISTS (
    SELECT 1 FROM (
      SELECT a.domain, a.domain_setup FROM agencies a WHERE a.status = 'active'
      UNION ALL
      SELECT c.domain, c.domain_setup FROM companies c JOIN agencies a ON a.id = c.agency_id
      WHERE a.status = 'active' AND c.status = 'active'
    ) p
    WHERE lower(p.domain) = lower(target_host)
      OR (p.domain_setup->'claim'->>'domain' = lower(target_host)
        AND p.domain_setup->'claim'->>'verifiedAt' IS NOT NULL)
  ) $fn$;
