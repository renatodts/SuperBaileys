-- One host, one owner, registrations included (104-one-domain-place, AD-124).
-- A registration that waits for its DNS keeps the host for 7 days from its start, or from its proof.
-- After that somebody else may register it, so nobody holds a host they do not control for ever; the
-- old registration may still prove itself, and the first that goes live has the host.
-- Only a host that changes is checked: rows from before this stay as they are.
CREATE FUNCTION panel_host_held(host text, but_agency uuid, but_company uuid, claims boolean)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$ SELECT EXISTS (
    SELECT 1 FROM (
      SELECT a.domain, a.domain_setup->'claim' AS claim FROM agencies a
      WHERE a.id IS DISTINCT FROM but_agency
      UNION ALL
      SELECT c.domain, c.domain_setup->'claim' FROM companies c
      WHERE c.id IS DISTINCT FROM but_company
    ) p
    WHERE lower(p.domain) = host
      -- both are ISO 8601 in UTC, so their text sorts as their time
      OR (claims AND lower(p.claim->>'domain') = host
        AND greatest(p.claim->>'at', p.claim->>'verifiedAt')
          > to_char(now() AT TIME ZONE 'UTC' - interval '7 days', 'YYYY-MM-DD"T"HH24:MI:SS'))
  ) $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION panel_host_held(text, uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION panel_domain_unique() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
DECLARE
  live text := lower(NEW.domain);
  claim text := lower(NEW.domain_setup->'claim'->>'domain');
  old_live text;
  old_claim text;
  agency uuid;
  company uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_live := lower(OLD.domain);
    old_claim := lower(OLD.domain_setup->'claim'->>'domain');
  END IF;
  IF TG_TABLE_NAME = 'agencies' THEN agency := NEW.id; ELSE company := NEW.id; END IF;
  IF live IS NOT NULL AND live IS DISTINCT FROM old_live THEN
    PERFORM pg_advisory_xact_lock(hashtext('panel_domain'), hashtext(live));
    -- a host it had registered goes live whoever registered it later: the caller asks for the proof
    IF panel_host_held(live, agency, company, live IS DISTINCT FROM old_claim) THEN
      RAISE EXCEPTION 'domain in use' USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  IF claim IS NOT NULL AND claim IS DISTINCT FROM old_claim THEN
    PERFORM pg_advisory_xact_lock(hashtext('panel_domain'), hashtext(claim));
    IF panel_host_held(claim, agency, company, true) THEN
      RAISE EXCEPTION 'domain in use' USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
DROP TRIGGER agencies_panel_domain ON agencies;
--> statement-breakpoint
CREATE TRIGGER agencies_panel_domain BEFORE INSERT OR UPDATE OF domain, domain_setup ON agencies
  FOR EACH ROW EXECUTE FUNCTION panel_domain_unique();
--> statement-breakpoint
DROP TRIGGER companies_panel_domain ON companies;
--> statement-breakpoint
CREATE TRIGGER companies_panel_domain BEFORE INSERT OR UPDATE OF domain, domain_setup ON companies
  FOR EACH ROW EXECUTE FUNCTION panel_domain_unique();
