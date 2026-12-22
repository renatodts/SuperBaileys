CREATE TABLE "deal_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"variant_id" text NOT NULL,
	"name" text NOT NULL,
	"variant" text DEFAULT '' NOT NULL,
	"price_cents" bigint NOT NULL,
	"quantity" integer NOT NULL,
	"position" integer NOT NULL,
	"priced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"base_url" text NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"send_secret" "bytea",
	"receive_secret" "bytea",
	"read_key" "bytea" NOT NULL,
	"feed_key" "bytea",
	"checked_at" timestamp with time zone,
	"check_code" text,
	"store_name" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "deal_items_variant_key" ON "deal_items" USING btree ("deal_id","store_id","variant_id");--> statement-breakpoint
CREATE INDEX "stores_company_idx" ON "stores" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stores_id_tenant_key" ON "stores" USING btree ("id","agency_id","company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deals_id_tenant_key" ON "deals" USING btree ("id","agency_id","company_id");--> statement-breakpoint
-- Hand-written from here (69-store-products door 1, AD-088): tenant isolation (AD-003) and ranges.
ALTER TABLE "stores" ADD CONSTRAINT "stores_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "stores" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stores" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "stores_tenant" ON "stores"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "deal_items" ADD CONSTRAINT "deal_items_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "deal_items" ADD CONSTRAINT "deal_items_deal_tenant_fk"
  FOREIGN KEY ("deal_id", "agency_id", "company_id") REFERENCES "deals" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "deal_items" ADD CONSTRAINT "deal_items_store_tenant_fk"
  FOREIGN KEY ("store_id", "agency_id", "company_id") REFERENCES "stores" ("id", "agency_id", "company_id");
--> statement-breakpoint
ALTER TABLE "deal_items" ADD CONSTRAINT "deal_items_ranges"
  CHECK ("quantity" >= 1 AND "price_cents" BETWEEN 0 AND 99999999999);
--> statement-breakpoint
ALTER TABLE "deal_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deal_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "deal_items_tenant" ON "deal_items"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
