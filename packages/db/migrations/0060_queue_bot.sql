ALTER TABLE "bot_runs" ADD COLUMN "queue_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "queue_bot_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "queues" ADD COLUMN "bot_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "queues" ADD COLUMN "bot_linked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "conversations_queue_bot_idx" ON "conversations" USING btree ("company_id","queue_bot_at") WHERE "conversations"."queue_bot_at" is not null;--> statement-breakpoint
-- Hand-written from here (75-queue-bot door 1): a queue links only to a flow of its own company and
-- a run only to a queue of its own; deleting either leaves the row without it.
ALTER TABLE "queues" ADD CONSTRAINT "queues_bot_agent_fk"
  FOREIGN KEY ("bot_agent_id", "agency_id", "company_id")
  REFERENCES "bot_agents" ("id", "agency_id", "company_id") ON DELETE SET NULL ("bot_agent_id");
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD CONSTRAINT "bot_runs_queue_fk"
  FOREIGN KEY ("queue_id", "agency_id", "company_id")
  REFERENCES "queues" ("id", "agency_id", "company_id") ON DELETE SET NULL ("queue_id");
--> statement-breakpoint
CREATE INDEX "queues_bot_agent_idx" ON "queues" ("bot_agent_id") WHERE "bot_agent_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "bot_runs_queue_idx" ON "bot_runs" ("queue_id") WHERE "queue_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "bot_runs" DROP CONSTRAINT "bot_runs_trigger_check";
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD CONSTRAINT "bot_runs_trigger_check"
  CHECK ("trigger" IN ('message', 'webhook', 'queue'));
--> statement-breakpoint
-- The sweep has no tenant until it knows which companies have an entry waiting for its queue's bot.
-- Ids only, of active companies of active agencies, whatever the queue's round-robin says.
CREATE FUNCTION queue_bot_entries()
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT c.agency_id, c.id
    FROM companies c
    JOIN agencies a ON a.id = c.agency_id AND a.status = 'active'
    WHERE c.status = 'active' AND EXISTS (
      SELECT 1 FROM conversations v
      WHERE v.company_id = c.id AND v.queue_bot_at IS NOT NULL AND v.status = 'waiting'
    )
    ORDER BY c.id
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION queue_bot_entries() FROM PUBLIC;
