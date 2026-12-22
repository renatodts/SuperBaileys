-- 63-sales-pipelines door 3 (AD-082): tenant isolation of the deal field definitions (AD-003), as
-- `custom_fields`. Hand-written: drizzle-kit emits neither FORCE RLS nor composite tenant FKs.
ALTER TABLE "deal_fields" ADD CONSTRAINT "deal_fields_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "deal_fields" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deal_fields" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "deal_fields_tenant" ON "deal_fields"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "deal_fields" ADD CONSTRAINT "deal_fields_key_format"
  CHECK ("key" ~ '^[a-z][a-z0-9_]{0,39}$');
--> statement-breakpoint
ALTER TABLE "deal_fields" ADD CONSTRAINT "deal_fields_options_array"
  CHECK (jsonb_typeof("options") = 'array');
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_custom_fields_object"
  CHECK (jsonb_typeof("custom_fields") = 'object');
