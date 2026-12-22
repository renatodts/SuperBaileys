CREATE TABLE "store_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"key" text NOT NULL,
	"type" text NOT NULL,
	"record_id" uuid,
	"number" bigint,
	"version" bigint,
	"result" text NOT NULL,
	"code" text,
	"field" text,
	"by_check" boolean DEFAULT false NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "heard_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_point" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_due_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_run_id" uuid;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_run_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_run_found" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_run_full" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_full_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_found" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "orders_code" text;--> statement-breakpoint
CREATE UNIQUE INDEX "store_events_key" ON "store_events" USING btree ("store_id","direction","key");--> statement-breakpoint
CREATE INDEX "store_events_company_idx" ON "store_events" USING btree ("company_id","at","id");--> statement-breakpoint
CREATE INDEX "store_events_at_idx" ON "store_events" USING btree ("at");
--> statement-breakpoint
-- Hand-written from here (73-store-check, AD-093): tenant isolation (AD-003), and what the worker asks
-- over every tenant.
ALTER TABLE "store_events" ADD CONSTRAINT "store_events_values" CHECK (
  "direction" IN ('out', 'in') AND "result" IN ('done', 'known', 'refused', 'failed')
);
--> statement-breakpoint
ALTER TABLE "store_events" ADD CONSTRAINT "store_events_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "store_events_tenant" ON "store_events"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
UPDATE "stores" s SET "heard_at" = (SELECT max(o.received_at) FROM store_orders o WHERE o.store_id = s.id);
--> statement-breakpoint
-- Stores whose orders are to be checked now: ids only, of active tenants.
CREATE FUNCTION stores_to_check()
  RETURNS TABLE (agency_id uuid, company_id uuid, store_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT s.agency_id, s.company_id, s.id
    FROM stores s
    JOIN companies c ON c.id = s.company_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.active AND s.orders_due_at <= clock_timestamp()
    ORDER BY s.orders_due_at, s.id
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stores_to_check() FROM PUBLIC;
--> statement-breakpoint
-- Events are kept 30 days from their last attempt; it takes nothing and tells only how many went.
CREATE FUNCTION purge_store_events() RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    WITH gone AS (
      DELETE FROM store_events WHERE id IN (
        SELECT id FROM store_events WHERE at < clock_timestamp() - interval '30 days'
        ORDER BY at LIMIT 10000 FOR UPDATE SKIP LOCKED)
      RETURNING 1)
    SELECT count(*)::int FROM gone
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_store_events() FROM PUBLIC;
