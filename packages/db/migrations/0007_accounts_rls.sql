-- Accounts and access (05-accounts, AD-024, AD-025): tenant isolation for invitations and the
-- audit log, the agency-wide usage and cross-agency helpers, and numbers that pause with their
-- agency or company. Hand-written: drizzle-kit does not emit FORCE RLS, composite FKs to non-pk
-- keys, check constraints or functions.

-- True when the transaction runs in an agency-wide scope (a master's manage scope, door 5).
CREATE FUNCTION app_all_companies() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.company_ids', true), '') = '*' $$;
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_role_check"
  CHECK ("role" IN ('master', 'admin', 'agent') AND (("role" = 'master') = ("company_id" IS NULL)));
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_company_needs_agency"
  CHECK ("company_id" IS NULL OR "agency_id" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "invitations_tenant" ON "invitations"
  USING ("agency_id" = app_current_agency() AND (
    ("company_id" IS NULL AND app_all_companies())
    OR ("company_id" IS NOT NULL AND app_company_visible("company_id"))))
  WITH CHECK ("agency_id" = app_current_agency() AND (
    ("company_id" IS NULL AND app_all_companies())
    OR ("company_id" IS NOT NULL AND app_company_visible("company_id"))));
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The runtime role reads only its agency's rows; it may insert an instance row (agency and company
-- null, e.g. a login that lands on no agency), which only the owner reads (break H2).
CREATE POLICY "audit_log_tenant" ON "audit_log"
  USING ("agency_id" = app_current_agency() AND ("company_id" IS NULL OR app_company_visible("company_id")))
  WITH CHECK (("agency_id" IS NULL AND "company_id" IS NULL)
    OR ("agency_id" = app_current_agency() AND ("company_id" IS NULL OR app_company_visible("company_id"))));
--> statement-breakpoint
-- Agency-wide usage for limits (door 3, door 7), whatever companies the caller can see (break H1).
-- companies: active; numbers: every row; users: distinct members; pending: distinct e-mails of
-- pending unexpired invitations not yet in the agency; email_in_agency: the given e-mail is a member.
CREATE FUNCTION agency_usage(target uuid, probe_email text)
  RETURNS TABLE (companies integer, numbers integer, users integer, pending integer, email_in_agency boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH members AS (
      SELECT user_id FROM agency_members WHERE agency_id = target
      UNION
      SELECT user_id FROM company_members WHERE agency_id = target
    ), member_emails AS (
      SELECT lower(u.email) AS email FROM users u JOIN members m ON m.user_id = u.id
    )
    SELECT
      (SELECT count(*)::int FROM companies c WHERE c.agency_id = target AND c.status = 'active'),
      (SELECT count(*)::int FROM wa_numbers n WHERE n.agency_id = target),
      (SELECT count(*)::int FROM members),
      (SELECT count(DISTINCT lower(i.email))::int FROM invitations i
        WHERE i.agency_id = target AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          AND i.expires_at > now() AND lower(i.email) NOT IN (SELECT email FROM member_emails)),
      (coalesce(lower(probe_email), '') IN (SELECT email FROM member_emails))
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agency_usage(uuid, text) FROM PUBLIC;
--> statement-breakpoint
-- True when the user is super-admin or belongs to any other agency, whatever its status or the
-- status of its companies (break C1): a master may not reset such a user's password.
CREATE FUNCTION user_outside_agency(target uuid, agency uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM users WHERE id = target AND is_super_admin)
      OR EXISTS (SELECT 1 FROM agency_members WHERE user_id = target AND agency_id <> agency)
      OR EXISTS (SELECT 1 FROM company_members WHERE user_id = target AND agency_id <> agency)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION user_outside_agency(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- Numbers pause with a blocked agency or an archived company and resume when it is active again
-- (door 6); keys are never touched here. Same signature and grant as 0003.
CREATE OR REPLACE FUNCTION wa_numbers_to_run()
  RETURNS TABLE (id uuid, agency_id uuid, company_id uuid, desired_state wa_desired_state, desired_version integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT n.id, n.agency_id, n.company_id, n.desired_state, n.desired_version
    FROM wa_numbers n
    JOIN agencies a ON a.id = n.agency_id
    JOIN companies c ON c.id = n.company_id
    WHERE n.desired_state <> 'stopped' AND a.status = 'active' AND c.status = 'active'
    ORDER BY n.created_at
  $$;
