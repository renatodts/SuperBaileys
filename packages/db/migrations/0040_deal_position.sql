-- 48-screen-layout door 1 (AD-064): manual deal order in a stage. Backfill keeps today's order
-- (newest change first) so no board changes on the day it ships (criterion 23).
ALTER TABLE "deals" ADD COLUMN "position" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "deals" d SET "position" = o.rn
FROM (
  SELECT id, (row_number() OVER (PARTITION BY stage_id ORDER BY updated_at DESC, id DESC) - 1)::double precision AS rn
  FROM "deals"
) o
WHERE o.id = d.id;--> statement-breakpoint
CREATE INDEX "deals_order_idx" ON "deals" USING btree ("stage_id","status","position");
