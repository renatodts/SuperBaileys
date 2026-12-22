ALTER TABLE "deal_sales" ADD COLUMN "link_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "quiet_version" integer;--> statement-breakpoint
CREATE INDEX "store_messages_sale_idx" ON "store_messages" USING btree ("company_id","sale_id") WHERE sale_id is not null;
--> statement-breakpoint
-- Hand-written from here (80-store-link-sent, AD-100): a message with the link of a sale left, so the sale has
-- a new version to tell. `quiet_version` marks one that changes nothing the store has answered; any other
-- change makes a greater version. The id is checked before the cast: one that fails would undo the status.
CREATE FUNCTION on_sale_link_sent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  BEGIN
    IF NEW.payload->>'sale' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
    UPDATE deal_sales r SET
      link_sent_at = clock_timestamp(),
      quiet_version = CASE WHEN (r.settled_version >= r.version AND r.code IS NULL)
        OR (r.quiet_version = r.version AND r.settled_version < r.version)
        THEN r.version + 1 ELSE r.quiet_version END,
      version = r.version + 1, message_id = gen_random_uuid(), attempts = 0,
      next_at = clock_timestamp(), failing_since = NULL, code = NULL, field = NULL
      FROM stores s
      WHERE r.deal_id = (NEW.payload->>'sale')::uuid AND r.won
        AND r.agency_id = NEW.agency_id AND r.company_id = NEW.company_id
        AND s.id = r.store_id AND r.started_at >= s.site_since
        -- one written for the store of another address; a minute for clocks that differ
        AND NEW.created_at >= r.started_at - interval '1 minute';
    RETURN NULL;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION on_sale_link_sent() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "messages_sale_link_sent" AFTER UPDATE OF "status" ON "messages"
  FOR EACH ROW WHEN (NEW.payload ? 'sale' AND NEW.direction = 'out'
    AND OLD.status IN ('pending', 'failed') AND NEW.status NOT IN ('pending', 'failed'))
  EXECUTE FUNCTION on_sale_link_sent();
--> statement-breakpoint
-- As in the migration before; a sale that starts over in another store forgets that its link was sent.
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
          renewed_at = NULL, link_sent_at = NULL, quiet_version = NULL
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
