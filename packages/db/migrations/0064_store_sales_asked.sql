CREATE TABLE "store_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"deal_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"requested_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "renewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "terms_shape" text;--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "changed_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "store_requests_request_key" ON "store_requests" USING btree ("store_id","request_id");--> statement-breakpoint
CREATE INDEX "store_requests_deal_idx" ON "store_requests" USING btree ("deal_id","created_at");
--> statement-breakpoint
-- Hand-written from here (79-store-sales, AD-099): tenant isolation (AD-003), and the version of a sale that
-- last changed what is sold or whether it is, which a click in the store's panel must have seen.
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_kind" CHECK ("kind" IN ('create', 'change', 'loss'));
--> statement-breakpoint
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_store_tenant_fk"
  FOREIGN KEY ("store_id", "agency_id", "company_id") REFERENCES "stores" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "store_requests_tenant" ON "store_requests"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
CREATE FUNCTION deal_sale_terms(items jsonb, d deals) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
  AS $fn$
    SELECT md5(jsonb_build_array(items, d.discount_cents, d.shipping_cents, d.received_cents)::text)
  $fn$;
--> statement-breakpoint
-- What is there already: a version before this one may have changed anything, so an older screen reads again.
UPDATE "deal_sales" r SET
  "changed_version" = r."version",
  "terms_shape" = CASE WHEN r."won" THEN (
    SELECT deal_sale_terms(
      (SELECT jsonb_agg(jsonb_build_array(i.variant_id, i.quantity) ORDER BY i.variant_id)
        FROM deal_items i WHERE i.deal_id = d.id), d)
    FROM deals d WHERE d.id = r."deal_id") ELSE 'lost' END;
--> statement-breakpoint
-- As in 0056, with `terms_shape` and `changed_version`; a sale that starts over in another store forgets what
-- the one before asked.
CREATE OR REPLACE FUNCTION track_deal_sale() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    v_deal uuid;
    d deals%ROWTYPE;
    s stores%ROWTYPE;
    r deal_sales%ROWTYPE;
    v_items jsonb;
    v_store uuid;
    v_shape text := 'lost';
    v_terms text := 'lost';
    v_known boolean;
    v_starts boolean;
  BEGIN
    IF TG_TABLE_NAME = 'deals' THEN
      IF TG_OP = 'DELETE' THEN v_deal := OLD.id; ELSE v_deal := NEW.id; END IF;
    ELSE
      IF TG_OP = 'DELETE' THEN v_deal := OLD.deal_id; ELSE v_deal := NEW.deal_id; END IF;
    END IF;
    SELECT * INTO d FROM deals WHERE id = v_deal;
    IF FOUND AND d.status = 'won' THEN
      SELECT jsonb_agg(jsonb_build_array(i.variant_id, i.quantity) ORDER BY i.variant_id),
             (array_agg(i.store_id))[1]
        INTO v_items, v_store
        FROM deal_items i WHERE i.deal_id = v_deal;
      IF v_items IS NOT NULL THEN
        v_shape := md5(jsonb_build_array(
          d.contact_id, v_items, d.discount_cents, d.shipping_cents, d.received_cents)::text);
        v_terms := deal_sale_terms(v_items, d);
      END IF;
    END IF;
    SELECT * INTO r FROM deal_sales WHERE deal_id = v_deal FOR UPDATE;
    v_known := FOUND;
    IF NOT v_known AND v_shape = 'lost' THEN RETURN NULL; END IF;
    SELECT * INTO s FROM stores WHERE id = coalesce(v_store, r.store_id);
    v_starts := v_shape <> 'lost' AND s.active AND s.sending AND d.closed_at >= s.sending_since;
    IF NOT v_known THEN
      IF v_starts THEN
        INSERT INTO deal_sales (deal_id, agency_id, company_id, store_id, shape, terms_shape, won, next_at, started_at)
          VALUES (v_deal, d.agency_id, d.company_id, s.id, v_shape, v_terms, true, clock_timestamp(), clock_timestamp());
      END IF;
    ELSIF r.started_at < s.site_since THEN
      -- told to the store of another address: it starts over in this one, or stays as it was
      IF v_starts THEN
        UPDATE deal_sales SET
          store_id = s.id, version = version + 1, shape = v_shape, won = true,
          accepted_version = 0, message_id = gen_random_uuid(), attempts = 0,
          next_at = clock_timestamp(), failing_since = NULL, tried_at = NULL, code = NULL,
          field = NULL, started_at = clock_timestamp(), state = NULL, problem = NULL,
          pending = false, order_number = NULL, items_cents = NULL, answered_at = NULL,
          link = NULL, terms_shape = v_terms, changed_version = version + 1, request_id = NULL,
          renewed_at = NULL
          WHERE deal_id = v_deal;
      END IF;
    ELSIF r.shape <> v_shape THEN
      UPDATE deal_sales SET
        version = version + 1, shape = v_shape, won = v_shape <> 'lost',
        message_id = gen_random_uuid(), attempts = 0, next_at = clock_timestamp(),
        failing_since = NULL, code = NULL, field = NULL, terms_shape = v_terms,
        changed_version = CASE WHEN terms_shape IS DISTINCT FROM v_terms THEN version + 1 ELSE changed_version END
        WHERE deal_id = v_deal;
    END IF;
    RETURN NULL;
  END
  $fn$;
