-- Tools and skills of AI agents (18-ai-tools door 1, AD-038): tenant isolation (AD-003) and
-- composite tenant FKs, so a skill link names only an agent and a skill of its own company.
-- `ai_settings` and `ai_global_skills` belong to the instance: no tenant, the runtime role may
-- only read them (REVOKE in roles.ts). Hand-written: drizzle-kit does not emit these.

ALTER TABLE "ai_skills" ADD CONSTRAINT "ai_skills_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_skills" ADD CONSTRAINT "ai_skills_sizes"
  CHECK (char_length("name") BETWEEN 1 AND 60 AND char_length("when") BETWEEN 1 AND 300
    AND char_length("content") BETWEEN 1 AND 20000);
--> statement-breakpoint
ALTER TABLE "ai_global_skills" ADD CONSTRAINT "ai_global_skills_sizes"
  CHECK (char_length("name") BETWEEN 1 AND 60 AND char_length("when") BETWEEN 1 AND 300
    AND char_length("content") BETWEEN 1 AND 20000);
--> statement-breakpoint
ALTER TABLE "ai_agent_skills" ADD CONSTRAINT "ai_agent_skills_agent_tenant_fk"
  FOREIGN KEY ("agent_id", "agency_id", "company_id")
  REFERENCES "ai_agents" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_agent_skills" ADD CONSTRAINT "ai_agent_skills_skill_tenant_fk"
  FOREIGN KEY ("skill_id", "agency_id", "company_id")
  REFERENCES "ai_skills" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_agent_skills" ADD CONSTRAINT "ai_agent_skills_one_source"
  CHECK (num_nonnulls("skill_id", "global_skill_id") = 1);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_singleton" CHECK ("id" = 1);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_provider"
  CHECK ("search_provider" IS NULL OR "search_provider" IN ('tavily', 'searxng'));
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_limits"
  CHECK ("search_daily_per_company" BETWEEN 0 AND 10000
    AND "search_monthly_instance" BETWEEN 0 AND 1000000);
--> statement-breakpoint
INSERT INTO "ai_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "ai_skills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_skills" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_skills_tenant" ON "ai_skills"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "ai_agent_skills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_agent_skills" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_agent_skills_tenant" ON "ai_agent_skills"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
