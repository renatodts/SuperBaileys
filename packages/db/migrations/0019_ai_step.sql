ALTER TABLE "ai_usage" ADD COLUMN "bot_run_id" uuid;--> statement-breakpoint
CREATE INDEX "ai_usage_bot_run_idx" ON "ai_usage" USING btree ("bot_run_id");--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_source_check";
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check" CHECK ("source" IN ('test', 'bot'));
