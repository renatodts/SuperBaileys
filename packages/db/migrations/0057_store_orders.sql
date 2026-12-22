CREATE TABLE "store_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"number" bigint NOT NULL,
	"version" bigint NOT NULL,
	"sale_id" text,
	"contact_id" uuid,
	"contact_via" text,
	"status" text NOT NULL,
	"withdrawal_asked_at" timestamp with time zone,
	"was_paid" boolean NOT NULL,
	"ordered_at" timestamp with time zone NOT NULL,
	"data" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "refused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "refused_code" text;--> statement-breakpoint
CREATE UNIQUE INDEX "store_orders_number_key" ON "store_orders" USING btree ("store_id","origin","number");--> statement-breakpoint
CREATE INDEX "store_orders_contact_idx" ON "store_orders" USING btree ("contact_id","ordered_at");--> statement-breakpoint
CREATE INDEX "store_orders_sale_idx" ON "store_orders" USING btree ("company_id","sale_id");--> statement-breakpoint
CREATE INDEX "store_orders_company_idx" ON "store_orders" USING btree ("company_id","ordered_at");
--> statement-breakpoint
-- Hand-written from here (71-store-orders, AD-090): tenant isolation (AD-003) and ranges. An order
-- outlives its contact, and names its deal without a key.
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_source_check" CHECK ("source" IN ('store'));
--> statement-breakpoint
ALTER TABLE "store_orders" ADD CONSTRAINT "store_orders_ranges" CHECK (
  "number" > 0 AND "version" > 0
  AND "contact_via" IN ('contact', 'sale', 'phone', 'email', 'created', 'person')
  AND ("contact_id" IS NULL OR "contact_via" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "store_orders" ADD CONSTRAINT "store_orders_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_orders" ADD CONSTRAINT "store_orders_store_tenant_fk"
  FOREIGN KEY ("store_id", "agency_id", "company_id") REFERENCES "stores" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_orders" ADD CONSTRAINT "store_orders_contact_tenant_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id") REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE SET NULL ("contact_id");
--> statement-breakpoint
ALTER TABLE "store_orders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_orders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "store_orders_tenant" ON "store_orders"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- Whose store a message is for, before any tenant is known: ids only, of active tenants.
CREATE FUNCTION store_for_call(target uuid)
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT s.agency_id, s.company_id
    FROM stores s
    JOIN companies c ON c.id = s.company_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.id = target
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION store_for_call(uuid) FROM PUBLIC;
