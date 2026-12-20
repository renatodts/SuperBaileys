-- WhatsApp numbers and credentials: company-scoped tenant isolation (AD-003, AD-009, AD-010).
-- Hand-written: drizzle-kit does not emit composite FKs to non-pk keys, FORCE RLS or functions.

ALTER TABLE "wa_numbers" ADD CONSTRAINT "wa_numbers_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "wa_auth_keys" ADD CONSTRAINT "wa_auth_keys_number_tenant_fk"
  FOREIGN KEY ("number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "wa_numbers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wa_numbers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "wa_numbers_tenant" ON "wa_numbers"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "wa_auth_keys" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wa_auth_keys" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "wa_auth_keys_tenant" ON "wa_auth_keys"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- The only cross-tenant read the gateway needs: which numbers to run. Ids and intent only.
-- SECURITY DEFINER runs it as the migration owner, the Postgres superuser of the install (like
-- withSystem), which row level security does not filter.
CREATE FUNCTION wa_numbers_to_run()
  RETURNS TABLE (id uuid, agency_id uuid, company_id uuid, desired_state wa_desired_state, desired_version integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT n.id, n.agency_id, n.company_id, n.desired_state, n.desired_version
    FROM wa_numbers n
    WHERE n.desired_state <> 'stopped'
    ORDER BY n.created_at
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION wa_numbers_to_run() FROM PUBLIC;
