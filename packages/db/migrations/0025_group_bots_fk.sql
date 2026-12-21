-- Bots in WhatsApp groups (25-group-bots door 1, AD-044): the group's flow stays in the group's
-- company (AD-003), and deleting the flow only clears the group's pick. Hand-written: drizzle-kit
-- does not emit composite tenant FKs or CHECKs.

ALTER TABLE "wa_groups" ADD CONSTRAINT "wa_groups_bot_agent_tenant_fk"
  FOREIGN KEY ("bot_agent_id", "agency_id", "company_id")
  REFERENCES "bot_agents" ("id", "agency_id", "company_id") ON DELETE SET NULL ("bot_agent_id");
--> statement-breakpoint
ALTER TABLE "wa_groups" ADD CONSTRAINT "wa_groups_bot_participant_mode_check"
  CHECK ("bot_participant_mode" IN ('all', 'only', 'except'));
