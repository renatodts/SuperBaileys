-- 42-bot-typing (AD-058): "Simular atendente" per flow agent (door 1).
ALTER TABLE "bot_agents" ADD COLUMN "simulate_typing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_agents" ADD COLUMN "reply_delay_min_s" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_agents" ADD COLUMN "reply_delay_max_s" integer DEFAULT 12 NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_agents" ADD CONSTRAINT "bot_agents_reply_delay_check" CHECK ("bot_agents"."reply_delay_min_s" BETWEEN 1 AND 120 AND "bot_agents"."reply_delay_max_s" BETWEEN 1 AND 120 AND "bot_agents"."reply_delay_min_s" <= "bot_agents"."reply_delay_max_s");
