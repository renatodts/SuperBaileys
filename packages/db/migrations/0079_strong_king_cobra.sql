ALTER TABLE "ai_agents" ADD COLUMN "check_replies" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Hand-written (114-check-before-answer door 2): the calls of a check have a source of their own.
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_source_check";
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check"
  CHECK ("source" IN ('test', 'bot', 'check', 'transcribe', 'builder'));
