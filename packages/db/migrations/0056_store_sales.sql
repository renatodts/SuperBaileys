CREATE TABLE "deal_sales" (
	"deal_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"shape" text NOT NULL,
	"won" boolean NOT NULL,
	"settled_version" integer DEFAULT 0 NOT NULL,
	"accepted_version" integer DEFAULT 0 NOT NULL,
	"message_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now(),
	"failing_since" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"code" text,
	"field" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text,
	"problem" text,
	"pending" boolean DEFAULT false NOT NULL,
	"order_number" text,
	"items_cents" bigint,
	"link" "bytea",
	"link_hash" text,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "discount_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "shipping_cents" bigint;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "received_cents" bigint;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "sending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "sending_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "site_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "limits" jsonb;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "agent_discount_percent" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "agents_mark_received" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "email_field" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "hold_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "hold_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "hold_code" text;--> statement-breakpoint
CREATE INDEX "deal_sales_due_idx" ON "deal_sales" USING btree ("store_id","next_at") WHERE settled_version < version;--> statement-breakpoint
CREATE INDEX "deal_sales_link_idx" ON "deal_sales" USING btree ("company_id","link_hash");
--> statement-breakpoint
-- Hand-written from here (70-store-sale-link, AD-089): tenant isolation (AD-003), ranges, and the
-- trigger that writes down, in the transaction of any change of a deal, what its store must be told.
UPDATE "stores" SET "site_since" = "created_at";
--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_agent_discount_range"
  CHECK ("agent_discount_percent" BETWEEN 0 AND 100);
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_terms_ranges" CHECK (
  "discount_cents" BETWEEN 0 AND 99999999999
  AND ("shipping_cents" IS NULL OR "shipping_cents" BETWEEN 0 AND 99999999999)
  AND ("received_cents" IS NULL OR "received_cents" BETWEEN 0 AND 99999999999)
);
--> statement-breakpoint
ALTER TABLE "deal_sales" ADD CONSTRAINT "deal_sales_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "deal_sales" ADD CONSTRAINT "deal_sales_store_tenant_fk"
  FOREIGN KEY ("store_id", "agency_id", "company_id") REFERENCES "stores" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "deal_sales" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deal_sales" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "deal_sales_tenant" ON "deal_sales"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- Runs once per changed row, at the commit: the first run writes the version, the others find the same
-- shape. Lock order: deal, store, deal_sales. The definer's rights reach rows by the changed deal's own
-- id only, so a change made in any context is seen.
CREATE FUNCTION track_deal_sale() RETURNS trigger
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
      END IF;
    END IF;
    SELECT * INTO r FROM deal_sales WHERE deal_id = v_deal FOR UPDATE;
    v_known := FOUND;
    IF NOT v_known AND v_shape = 'lost' THEN RETURN NULL; END IF;
    SELECT * INTO s FROM stores WHERE id = coalesce(v_store, r.store_id);
    v_starts := v_shape <> 'lost' AND s.active AND s.sending AND d.closed_at >= s.sending_since;
    IF NOT v_known THEN
      IF v_starts THEN
        INSERT INTO deal_sales (deal_id, agency_id, company_id, store_id, shape, won, next_at, started_at)
          VALUES (v_deal, d.agency_id, d.company_id, s.id, v_shape, true, clock_timestamp(), clock_timestamp());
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
          link = NULL
          WHERE deal_id = v_deal;
      END IF;
    ELSIF r.shape <> v_shape THEN
      UPDATE deal_sales SET
        version = version + 1, shape = v_shape, won = v_shape <> 'lost',
        message_id = gen_random_uuid(), attempts = 0, next_at = clock_timestamp(),
        failing_since = NULL, code = NULL, field = NULL
        WHERE deal_id = v_deal;
    END IF;
    RETURN NULL;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION track_deal_sale() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "deals_track_sale"
  AFTER INSERT OR DELETE OR UPDATE OF "contact_id", "status", "discount_cents", "shipping_cents", "received_cents"
  ON "deals" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION track_deal_sale();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "deal_items_track_sale"
  AFTER INSERT OR UPDATE OR DELETE
  ON "deal_items" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION track_deal_sale();
--> statement-breakpoint
-- The stores with a sale to send now, over every tenant: ids only.
CREATE FUNCTION stores_to_send()
  RETURNS TABLE (agency_id uuid, company_id uuid, store_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT s.agency_id, s.company_id, s.id
    FROM stores s
    JOIN companies c ON c.id = s.company_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.active AND s.sending
      AND (s.hold_until IS NULL OR s.hold_until <= now())
      AND EXISTS (
        SELECT 1 FROM deal_sales d
        WHERE d.store_id = s.id AND d.settled_version < d.version
          AND d.next_at <= now() AND d.started_at >= s.site_since
      )
    ORDER BY s.id
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stores_to_send() FROM PUBLIC;
