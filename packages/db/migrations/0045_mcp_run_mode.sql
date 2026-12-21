-- 56-bot-reevaluate: when an MCP write of a planned bot turn runs. Existing picks keep today's
-- behaviour (`now`); new picks default to `after_send` (PO proxy Q1).
ALTER TABLE "ai_agent_mcp_tools" ADD COLUMN "run_mode" text DEFAULT 'now' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ALTER COLUMN "run_mode" SET DEFAULT 'after_send';--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ADD CONSTRAINT "ai_agent_mcp_tools_run_mode_check" CHECK ("run_mode" IN ('now', 'after_send'));
