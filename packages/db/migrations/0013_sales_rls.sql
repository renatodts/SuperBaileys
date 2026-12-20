-- Sales funnel (09-sales door 1, AD-029): company-scoped tenant isolation (AD-003) and composite
-- tenant FKs, so a deal can only point at a contact, conversation and stage of its own company and
-- a stage of its own funnel. Hand-written: drizzle-kit does not emit composite FKs to non-pk keys,
-- check constraints, column-list SET NULL or FORCE RLS.

ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "stages" ADD CONSTRAINT "stages_pipeline_tenant_fk"
  FOREIGN KEY ("pipeline_id", "agency_id", "company_id")
  REFERENCES "pipelines" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_stage_tenant_fk"
  FOREIGN KEY ("stage_id", "pipeline_id", "agency_id", "company_id")
  REFERENCES "stages" ("id", "pipeline_id", "agency_id", "company_id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_contact_tenant_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_conversation_tenant_fk"
  FOREIGN KEY ("conversation_id", "agency_id", "company_id")
  REFERENCES "conversations" ("id", "agency_id", "company_id") ON DELETE SET NULL ("conversation_id");
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_value_cents_range"
  CHECK ("value_cents" IS NULL OR ("value_cents" >= 0 AND "value_cents" <= 99999999999));
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_lost_reason_only_lost"
  CHECK ("lost_reason" IS NULL OR "status" = 'lost');
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_closed_at_status"
  CHECK (("status" = 'open') = ("closed_at" IS NULL));
--> statement-breakpoint
ALTER TABLE "pipelines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pipelines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "pipelines_tenant" ON "pipelines"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "stages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "stages_tenant" ON "stages"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "deals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deals" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "deals_tenant" ON "deals"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
