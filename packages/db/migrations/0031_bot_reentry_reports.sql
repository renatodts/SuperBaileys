-- 33-bot-fixes-reports (AD-050): per-agent re-entry window (door 1) and the report index (door 2).
ALTER TABLE "bot_agents" ADD COLUMN "reentry_hours" integer DEFAULT 12 NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_agents" ADD CONSTRAINT "bot_agents_reentry_hours_check" CHECK ("bot_agents"."reentry_hours" BETWEEN 1 AND 168);--> statement-breakpoint
CREATE INDEX "bot_runs_company_started_idx" ON "bot_runs" USING btree ("company_id","started_at");
