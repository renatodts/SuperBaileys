ALTER TABLE "ai_agents" ADD COLUMN "tools_off" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "crm_tools" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- a tool the installation has off could not be used: its tick goes, so the agent follows the default (AD-118)
UPDATE "ai_agents" a SET "tools" = array(SELECT t FROM unnest(a."tools") t WHERE t <> ALL (s."disabled_tools"))
FROM "ai_settings" s WHERE s."id" = 1 AND a."tools" && s."disabled_tools";
