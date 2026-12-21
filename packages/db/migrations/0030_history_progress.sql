ALTER TABLE "wa_numbers" ADD COLUMN "history_messages" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "history_conversations" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "history_last_at" timestamp with time zone;--> statement-breakpoint
-- 28-history-progress door 1: count what history already brought. The aggregate runs first, then
-- each number is updated once, so the scan never holds a lock on a number row.
WITH agg AS (
  SELECT "wa_number_id" AS id, count(*)::int AS msgs, count(DISTINCT "conversation_id")::int AS convs
  FROM "messages"
  WHERE "payload" ? 'history'
  GROUP BY "wa_number_id"
)
UPDATE "wa_numbers" n
SET "history_messages" = agg.msgs, "history_conversations" = agg.convs
FROM agg
WHERE n."id" = agg.id;
