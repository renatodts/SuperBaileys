-- WhatsApp groups in the inbox (23-wa-groups door 1, AD-042): tenant isolation (AD-003),
-- composite tenant FKs, and exactly one counterpart per conversation (a contact or a group).
-- Hand-written: drizzle-kit does not emit these.

ALTER TABLE "wa_groups" ADD CONSTRAINT "wa_groups_number_tenant_fk"
  FOREIGN KEY ("wa_number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "wa_group_participants" ADD CONSTRAINT "wa_group_participants_group_tenant_fk"
  FOREIGN KEY ("group_id", "agency_id", "company_id")
  REFERENCES "wa_groups" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_group_tenant_fk"
  FOREIGN KEY ("group_id", "agency_id", "company_id")
  REFERENCES "wa_groups" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_one_counterpart"
  CHECK (num_nonnulls("contact_id", "group_id") = 1);
--> statement-breakpoint
ALTER TABLE "wa_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wa_groups" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "wa_groups_tenant" ON "wa_groups"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "wa_group_participants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wa_group_participants" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "wa_group_participants_tenant" ON "wa_group_participants"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
