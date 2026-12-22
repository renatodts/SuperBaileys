CREATE TABLE "store_contacts" (
	"contact_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"shape" text NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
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
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"feed_position" bigint
);
--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_sales" ADD COLUMN "feed_position" bigint;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "contacts_hold_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "contacts_hold_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "contacts_hold_code" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "feed_position" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "feed_read_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "store_contacts_due_idx" ON "store_contacts" USING btree ("store_id","next_at") WHERE settled_version < version;--> statement-breakpoint
CREATE INDEX "store_contacts_feed_idx" ON "store_contacts" USING btree ("store_id","feed_position");--> statement-breakpoint
CREATE INDEX "deal_sales_feed_idx" ON "deal_sales" USING btree ("store_id","feed_position");
--> statement-breakpoint
-- Hand-written from here (72-store-contacts, AD-092): tenant isolation (AD-003), and the triggers that
-- write down, in the transaction of any change, what the company's store must hear of who bought.
ALTER TABLE "store_contacts" ADD CONSTRAINT "store_contacts_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_contacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_contacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "store_contacts_tenant" ON "store_contacts"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
UPDATE "deal_sales" SET "changed_at" = "started_at";
--> statement-breakpoint
-- What a store gets of a contact, in its own messages and inside a sale: the name a customer may see
-- (`customerName`, AD-087), the phone with the ninth digit of a Brazilian mobile, and the chosen e-mail.
CREATE FUNCTION store_contact_view(c contacts, email_field text) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
  AS $fn$
    SELECT jsonb_build_object(
      'name', CASE WHEN c.saved_name <> '' AND c.name = c.saved_name THEN c.push_name ELSE c.name END,
      'whatsapp', regexp_replace(
        coalesce(c.phone, substring(c.jid from '^([0-9]+)@s\.whatsapp\.net$')),
        '^(55[0-9]{2})([6-9][0-9]{7})$', '\19\2'),
      'email', CASE WHEN jsonb_typeof(c.custom_fields -> email_field) = 'string'
        THEN nullif(c.custom_fields ->> email_field, '') END)
  $fn$;
--> statement-breakpoint
-- Who bought in the store as it is now: a won deal with one of its products, or one of its orders.
CREATE FUNCTION store_contact_fits(target_contact uuid, target_store uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
  AS $fn$
    SELECT EXISTS (
      SELECT 1 FROM stores s
      WHERE s.id = target_store AND (
        EXISTS (
          SELECT 1 FROM deals d JOIN deal_items i ON i.deal_id = d.id
          WHERE d.contact_id = target_contact AND d.status = 'won'
            AND i.store_id = s.id AND i.priced_at >= s.site_since)
        OR EXISTS (
          SELECT 1 FROM store_orders o
          WHERE o.contact_id = target_contact AND o.store_id = s.id AND o.received_at >= s.site_since)
      ))
  $fn$;
--> statement-breakpoint
-- `why`: 'changed' (only a contact with a row), 'bought' (starts one if it fits), 'known' (the store may
-- have this person already, under this id or one merged into it). It locks rows of `store_contacts` only, and
-- before it reads the store: a new choice of the e-mail field locks them too, so one always sees the other.
CREATE FUNCTION track_store_contact(target uuid, company uuid, why text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    s stores%ROWTYPE;
    c contacts%ROWTYPE;
    r store_contacts%ROWTYPE;
    v_shape text;
    v_current boolean;
    v_heir uuid;
  BEGIN
    SELECT * INTO r FROM store_contacts WHERE contact_id = target FOR UPDATE;
    v_current := FOUND;
    SELECT * INTO s FROM stores WHERE company_id = company ORDER BY created_at, id LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    v_current := v_current AND r.store_id = s.id AND r.started_at >= s.site_since;
    IF why = 'changed' AND NOT v_current THEN RETURN; END IF;
    SELECT * INTO c FROM contacts WHERE id = target AND company_id = company;
    IF NOT FOUND THEN
      IF NOT v_current OR r.deleted THEN RETURN; END IF;
      UPDATE store_contacts SET
        version = version + 1, shape = 'deleted', deleted = true, message_id = gen_random_uuid(),
        attempts = 0, next_at = clock_timestamp(), failing_since = NULL, code = NULL, field = NULL
        WHERE contact_id = target;
      IF r.tried_at IS NOT NULL THEN
        SELECT new_id INTO v_heir FROM merged_records WHERE old_id = target AND kind = 'contact';
        IF FOUND THEN PERFORM track_store_contact(v_heir, company, 'known'); END IF;
      END IF;
      RETURN;
    END IF;
    v_shape := md5(store_contact_view(c, s.email_field)::text);
    IF v_current THEN
      IF r.shape <> v_shape THEN
        UPDATE store_contacts SET
          version = version + 1, shape = v_shape, message_id = gen_random_uuid(), attempts = 0,
          next_at = clock_timestamp(), failing_since = NULL, code = NULL, field = NULL
          WHERE contact_id = target;
      END IF;
      IF why = 'known' AND r.tried_at IS NULL THEN
        UPDATE store_contacts SET tried_at = clock_timestamp() WHERE contact_id = target;
      END IF;
      RETURN;
    END IF;
    IF why <> 'known' AND NOT store_contact_fits(target, s.id) THEN RETURN; END IF;
    INSERT INTO store_contacts AS t
        (contact_id, agency_id, company_id, store_id, shape, next_at, started_at, tried_at)
      VALUES (target, c.agency_id, c.company_id, s.id, v_shape, clock_timestamp(), clock_timestamp(),
        CASE WHEN why = 'known' THEN clock_timestamp() END)
      ON CONFLICT (contact_id) DO UPDATE SET
        store_id = EXCLUDED.store_id, version = t.version + 1, accepted_version = 0, shape = EXCLUDED.shape,
        message_id = gen_random_uuid(), attempts = 0, next_at = EXCLUDED.next_at,
        failing_since = NULL, tried_at = EXCLUDED.tried_at, code = NULL, field = NULL,
        started_at = EXCLUDED.started_at
      WHERE t.store_id <> s.id OR t.started_at < s.site_since;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION track_store_contact(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION on_store_contact() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    v_contact uuid;
    v_company uuid;
  BEGIN
    IF TG_TABLE_NAME = 'contacts' THEN
      PERFORM track_store_contact(OLD.id, OLD.company_id, 'changed');
    ELSIF TG_TABLE_NAME = 'deal_items' THEN
      SELECT contact_id, company_id INTO v_contact, v_company
        FROM deals WHERE id = NEW.deal_id AND status = 'won';
      IF FOUND THEN PERFORM track_store_contact(v_contact, v_company, 'bought'); END IF;
    ELSE
      PERFORM track_store_contact(NEW.contact_id, NEW.company_id, 'bought');
    END IF;
    RETURN NULL;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION on_store_contact() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "contacts_track_store"
  AFTER DELETE OR UPDATE OF "name", "saved_name", "push_name", "phone", "jid", "custom_fields"
  ON "contacts" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION on_store_contact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "deals_track_store_contact"
  AFTER INSERT OR UPDATE OF "contact_id", "status"
  ON "deals" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'won') EXECUTE FUNCTION on_store_contact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "deal_items_track_store_contact"
  AFTER INSERT OR UPDATE
  ON "deal_items" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION on_store_contact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "store_orders_track_store_contact"
  AFTER INSERT OR UPDATE OF "contact_id", "received_at"
  ON "store_orders" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.contact_id IS NOT NULL) EXECUTE FUNCTION on_store_contact();
--> statement-breakpoint
-- A new version, whoever writes it, is a new change for the store to read: it loses its position.
CREATE FUNCTION store_change_moves() RETURNS trigger
  LANGUAGE plpgsql
  AS $fn$
  BEGIN
    NEW.changed_at := clock_timestamp();
    NEW.feed_position := NULL;
    RETURN NEW;
  END
  $fn$;
--> statement-breakpoint
CREATE TRIGGER "deal_sales_change_moves" BEFORE UPDATE ON "deal_sales"
  FOR EACH ROW WHEN (NEW.version <> OLD.version) EXECUTE FUNCTION store_change_moves();
--> statement-breakpoint
CREATE TRIGGER "store_contacts_change_moves" BEFORE UPDATE ON "store_contacts"
  FOR EACH ROW WHEN (NEW.version <> OLD.version) EXECUTE FUNCTION store_change_moves();
--> statement-breakpoint
-- The stores with a sale or a contact to send now, over every tenant: ids only.
CREATE OR REPLACE FUNCTION stores_to_send()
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
      AND (
        EXISTS (
          SELECT 1 FROM deal_sales d
          WHERE d.store_id = s.id AND d.settled_version < d.version
            AND d.next_at <= now() AND d.started_at >= s.site_since)
        OR ((s.contacts_hold_until IS NULL OR s.contacts_hold_until <= now()) AND EXISTS (
          SELECT 1 FROM store_contacts t
          WHERE t.store_id = s.id AND t.settled_version < t.version
            AND t.next_at <= now() AND t.started_at >= s.site_since
            AND (t.tried_at IS NOT NULL
              OR (NOT t.deleted AND store_contact_fits(t.contact_id, s.id)))))
      )
    ORDER BY s.id
  $fn$;
--> statement-breakpoint
-- Who already bought. A sale that left took its contact with it, so the store may know that one.
SELECT track_store_contact(x.contact_id, x.company_id, x.why)
FROM (
  SELECT d.contact_id, d.company_id, 'known' AS why
  FROM deal_sales r JOIN deals d ON d.id = r.deal_id JOIN stores s ON s.id = r.store_id
  WHERE r.won AND r.tried_at IS NOT NULL AND r.started_at >= s.site_since
  UNION
  SELECT d.contact_id, d.company_id, 'bought' FROM deals d WHERE d.status = 'won'
    AND EXISTS (SELECT 1 FROM deal_items i WHERE i.deal_id = d.id)
  UNION
  SELECT o.contact_id, o.company_id, 'bought' FROM store_orders o WHERE o.contact_id IS NOT NULL
) x
ORDER BY x.contact_id, x.why DESC;
