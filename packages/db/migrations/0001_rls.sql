-- Tenant isolation (AD-003). Hand-written: drizzle-kit does not emit FORCE ROW LEVEL SECURITY.
-- Every table with agency_id must be listed here or in a later migration; the rls-coverage
-- test fails otherwise.

CREATE FUNCTION app_current_agency() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.agency_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_company_visible(company uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT CASE coalesce(current_setting('app.company_ids', true), '')
      WHEN '*' THEN true
      WHEN '' THEN false
      ELSE company = ANY (string_to_array(current_setting('app.company_ids', true), ',')::uuid[])
    END
  $$;
--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_id_agency_key" UNIQUE ("id", "agency_id");
--> statement-breakpoint
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "agencies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agencies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agencies_tenant" ON "agencies"
  USING ("id" = app_current_agency()) WITH CHECK ("id" = app_current_agency());
--> statement-breakpoint
ALTER TABLE "agency_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agency_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agency_members_tenant" ON "agency_members"
  USING ("agency_id" = app_current_agency()) WITH CHECK ("agency_id" = app_current_agency());
--> statement-breakpoint
ALTER TABLE "companies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "companies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "companies_tenant" ON "companies"
  USING ("agency_id" = app_current_agency() AND app_company_visible("id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("id"));
--> statement-breakpoint
ALTER TABLE "company_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "company_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "company_members_tenant" ON "company_members"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
