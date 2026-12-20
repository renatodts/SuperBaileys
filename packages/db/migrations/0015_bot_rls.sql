-- Bot by flow (10-bot door 1, AD-030): company-scoped tenant isolation (AD-003) and composite
-- tenant FKs, so a number links only to an agent of its own company and a run only to a
-- conversation and an agent of its own company. Hand-written: drizzle-kit does not emit composite
-- FKs to non-pk keys, column-list SET NULL, check constraints or FORCE RLS.

ALTER TABLE "bot_agents" ADD CONSTRAINT "bot_agents_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "bot_agents" ADD CONSTRAINT "bot_agents_entry_minutes_range"
  CHECK ("entry_minutes" IS NULL OR ("entry_minutes" >= 1 AND "entry_minutes" <= 1440));
--> statement-breakpoint
ALTER TABLE "bot_agents" ADD CONSTRAINT "bot_agents_max_messages_range"
  CHECK ("max_messages" >= 1 AND "max_messages" <= 100);
--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD CONSTRAINT "wa_numbers_bot_agent_tenant_fk"
  FOREIGN KEY ("bot_agent_id", "agency_id", "company_id")
  REFERENCES "bot_agents" ("id", "agency_id", "company_id") ON DELETE SET NULL ("bot_agent_id");
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD CONSTRAINT "bot_runs_conversation_tenant_fk"
  FOREIGN KEY ("conversation_id", "agency_id", "company_id")
  REFERENCES "conversations" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD CONSTRAINT "bot_runs_agent_tenant_fk"
  FOREIGN KEY ("agent_id", "agency_id", "company_id")
  REFERENCES "bot_agents" ("id", "agency_id", "company_id") ON DELETE SET NULL ("agent_id");
--> statement-breakpoint
ALTER TABLE "bot_agents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bot_agents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "bot_agents_tenant" ON "bot_agents"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "bot_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bot_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "bot_runs_tenant" ON "bot_runs"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
