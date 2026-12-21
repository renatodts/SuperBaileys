ALTER TABLE "conversations" ADD COLUMN "history_state" text DEFAULT 'idle' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "history_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "history_anchor" jsonb;--> statement-breakpoint
-- 26-history-sync door 1: the request state of older history (hand-written CHECK).
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_history_state_check"
  CHECK ("history_state" IN ('idle', 'requested', 'failed', 'exhausted'));
