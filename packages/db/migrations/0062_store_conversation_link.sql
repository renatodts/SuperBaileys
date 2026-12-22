ALTER TABLE "stores" ADD COLUMN "panel_heard" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "panel_origin" text;--> statement-breakpoint
CREATE INDEX "conversations_contact_idx" ON "conversations" USING btree ("contact_id");
--> statement-breakpoint
-- Hand-written from here (77-store-conversation-link, AD-097). What a store gets of a contact, now with the
-- address of the conversation: left out while there is none, so what was told before keeps its hash. The
-- function of two arguments stays for the version before this one.
CREATE FUNCTION store_contact_view(c contacts, email_field text, panel_origin text) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
  AS $fn$
    SELECT store_contact_view(c, email_field) || CASE
      WHEN panel_origin IS NOT NULL AND EXISTS (SELECT 1 FROM conversations v WHERE v.contact_id = c.id)
      THEN jsonb_build_object('conversationUrl', panel_origin || '/c/' || c.id)
      ELSE '{}'::jsonb END
  $fn$;
--> statement-breakpoint
-- As in 0058, with the address.
CREATE OR REPLACE FUNCTION track_store_contact(target uuid, company uuid, why text) RETURNS void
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
    v_shape := md5(store_contact_view(c, s.email_field, s.panel_origin)::text);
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
-- The first conversation of a contact, or the last one gone.
CREATE FUNCTION on_store_conversation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  BEGIN
    IF TG_OP <> 'INSERT' AND OLD.contact_id IS NOT NULL THEN
      PERFORM track_store_contact(OLD.contact_id, OLD.company_id, 'changed');
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.contact_id IS NOT NULL THEN
      PERFORM track_store_contact(NEW.contact_id, NEW.company_id, 'changed');
    END IF;
    RETURN NULL;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION on_store_conversation() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "conversations_track_store"
  AFTER INSERT OR DELETE OR UPDATE OF "contact_id"
  ON "conversations" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION on_store_conversation();
--> statement-breakpoint
-- As in 0058, and a store that calls another domain has its contacts to be told again.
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
        s.panel_heard IS DISTINCT FROM s.panel_origin
        OR EXISTS (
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
