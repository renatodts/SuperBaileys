-- MCP servers of AI agents (35-mcp-servers door 1, AD-052): tenant isolation (AD-003) and
-- composite tenant FKs, so a pick names only an agent and a server of its own company.
-- `ai_global_mcp_servers` belongs to the instance: no tenant, the runtime role may only read it
-- (REVOKE in roles.ts). `agency_ai_hidden` is an agency table. Hand-written: drizzle-kit does not
-- emit these.

ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_sizes"
  CHECK (char_length("name") BETWEEN 1 AND 60 AND char_length("url") BETWEEN 1 AND 500
    AND cardinality("header_names") <= 5);
--> statement-breakpoint
ALTER TABLE "ai_global_mcp_servers" ADD CONSTRAINT "ai_global_mcp_servers_sizes"
  CHECK (char_length("name") BETWEEN 1 AND 60 AND char_length("url") BETWEEN 1 AND 500
    AND cardinality("header_names") <= 5 AND "daily_per_company" BETWEEN 0 AND 100000);
--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ADD CONSTRAINT "ai_agent_mcp_tools_agent_tenant_fk"
  FOREIGN KEY ("agent_id", "agency_id", "company_id")
  REFERENCES "ai_agents" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ADD CONSTRAINT "ai_agent_mcp_tools_server_tenant_fk"
  FOREIGN KEY ("server_id", "agency_id", "company_id")
  REFERENCES "mcp_servers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ADD CONSTRAINT "ai_agent_mcp_tools_one_source"
  CHECK (num_nonnulls("server_id", "global_server_id") = 1);
--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ADD CONSTRAINT "ai_agent_mcp_tools_tool_size"
  CHECK (char_length("tool") BETWEEN 1 AND 200);
--> statement-breakpoint
ALTER TABLE "agency_ai_hidden" ADD CONSTRAINT "agency_ai_hidden_kind"
  CHECK ("kind" IN ('mcp', 'skill', 'tool') AND char_length("ref") BETWEEN 1 AND 100);
--> statement-breakpoint
ALTER TABLE "mcp_servers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mcp_servers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "mcp_servers_tenant" ON "mcp_servers"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_agent_mcp_tools_tenant" ON "ai_agent_mcp_tools"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "agency_ai_hidden" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agency_ai_hidden" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agency_ai_hidden_tenant" ON "agency_ai_hidden"
  USING ("agency_id" = app_current_agency())
  WITH CHECK ("agency_id" = app_current_agency());
