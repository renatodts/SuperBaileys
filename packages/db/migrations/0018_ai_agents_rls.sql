-- AI connections and agents (13-ai-agents door 1, AD-034): tenant isolation (AD-003) and
-- composite tenant FKs, so an agent uses only a connection of its own agency and a usage row
-- points only at its own company's agent. Hand-written: drizzle-kit does not emit composite FKs
-- to non-pk keys, column-list SET NULL, check constraints or FORCE RLS.

ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_connection_agency_fk"
  FOREIGN KEY ("connection_id", "agency_id") REFERENCES "ai_connections" ("id", "agency_id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_max_tokens_range"
  CHECK ("max_tokens" >= 1 AND "max_tokens" <= 8000);
--> statement-breakpoint
ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_temperature_range"
  CHECK ("temperature" IS NULL OR ("temperature" >= 0 AND "temperature" <= 2));
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_budget_range"
  CHECK ("monthly_tokens_per_company" >= 0 AND "monthly_tokens_per_company" <= 1000000000);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_agent_tenant_fk"
  FOREIGN KEY ("agent_id", "agency_id", "company_id")
  REFERENCES "ai_agents" ("id", "agency_id", "company_id") ON DELETE SET NULL ("agent_id");
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_connection_agency_fk"
  FOREIGN KEY ("connection_id", "agency_id")
  REFERENCES "ai_connections" ("id", "agency_id") ON DELETE SET NULL ("connection_id");
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check" CHECK ("source" IN ('test'));
--> statement-breakpoint
ALTER TABLE "ai_connections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_connections" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_connections_tenant" ON "ai_connections"
  USING ("agency_id" = app_current_agency()) WITH CHECK ("agency_id" = app_current_agency());
--> statement-breakpoint
ALTER TABLE "ai_agents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_agents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_agents_tenant" ON "ai_agents"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_usage" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_usage_tenant" ON "ai_usage"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
