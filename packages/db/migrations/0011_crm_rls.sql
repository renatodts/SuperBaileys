-- CRM (08-crm door 1, AD-028): company-scoped tenant isolation (AD-003) and composite tenant FKs,
-- so a tag can only be put on a contact of its own company. Hand-written: drizzle-kit does not
-- emit composite FKs to non-pk keys, check constraints or FORCE RLS.

ALTER TABLE "tags" ADD CONSTRAINT "tags_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "contact_tags" ADD CONSTRAINT "contact_tags_contact_tenant_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "contact_tags" ADD CONSTRAINT "contact_tags_tag_tenant_fk"
  FOREIGN KEY ("tag_id", "agency_id", "company_id")
  REFERENCES "tags" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_key_format"
  CHECK ("key" ~ '^[a-z][a-z0-9_]{0,39}$');
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_options_array"
  CHECK (jsonb_typeof("options") = 'array');
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_custom_fields_object"
  CHECK (jsonb_typeof("custom_fields") = 'object');
--> statement-breakpoint
ALTER TABLE "tags" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tags" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tags_tenant" ON "tags"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "contact_tags" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_tags" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "contact_tags_tenant" ON "contact_tags"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "custom_fields" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "custom_fields" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "custom_fields_tenant" ON "custom_fields"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
