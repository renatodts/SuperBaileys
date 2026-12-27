-- 134-continuous-bot (AD-153): the service closes by itself and the bot answers whoever comes back.
ALTER TABLE "bot_agents" ADD COLUMN "continuous" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_agents" ADD COLUMN "daily_messages" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_agents" ADD CONSTRAINT "bot_agents_daily_messages_check" CHECK ("bot_agents"."daily_messages" BETWEEN 1 AND 500);
