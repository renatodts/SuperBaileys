CREATE TABLE "store_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"chat_message_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"sale_id" text,
	"order_number" bigint,
	"requested_by" text NOT NULL,
	"requested_by_id" text,
	"link_hashes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"settled_version" integer DEFAULT 1 NOT NULL,
	"message_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now(),
	"failing_since" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"code" text,
	"field" text,
	"started_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "default_number_id" uuid;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "test_numbers" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "tell_messages_since" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "store_messages_request_key" ON "store_messages" USING btree ("store_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_messages_chat_key" ON "store_messages" USING btree ("chat_message_id");--> statement-breakpoint
CREATE INDEX "store_messages_due_idx" ON "store_messages" USING btree ("store_id","next_at") WHERE settled_version < version;--> statement-breakpoint
CREATE INDEX "store_messages_waiting_idx" ON "store_messages" USING btree ("expires_at") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "store_messages_links_idx" ON "store_messages" USING btree ("company_id") WHERE link_hashes <> '{}';
--> statement-breakpoint
-- Hand-written from here (78-store-messages, AD-098): tenant isolation (AD-003) and ranges.
ALTER TABLE "stores" ADD CONSTRAINT "stores_default_number_tenant_fk"
  FOREIGN KEY ("default_number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE SET NULL ("default_number_id");
--> statement-breakpoint
ALTER TABLE "store_messages" ADD CONSTRAINT "store_messages_values" CHECK (
  "purpose" IN ('sale_link', 'payment_reminder', 'pickup', 'tracking', 'undelivered', 'other')
  AND "status" IN ('queued', 'sent', 'failed')
  AND ("status" = 'failed') = ("error" IS NOT NULL)
  AND "error" IN ('expired', 'whatsapp_disconnected', 'send_error', 'unknown', 'other')
);
--> statement-breakpoint
ALTER TABLE "store_messages" ADD CONSTRAINT "store_messages_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_messages" ADD CONSTRAINT "store_messages_store_tenant_fk"
  FOREIGN KEY ("store_id", "agency_id", "company_id") REFERENCES "stores" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_messages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "store_messages_tenant" ON "store_messages"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- What became of a message the store asked for: a new version to tell. One that left stays sent, whatever
-- is heard later. The first 15 seconds belong to the answer of the request itself.
CREATE FUNCTION on_store_message_status() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    v_status text := CASE NEW.status WHEN 'failed' THEN 'failed' WHEN 'pending' THEN 'queued' ELSE 'sent' END;
    v_error text := CASE WHEN NEW.status <> 'failed' THEN NULL
      WHEN NEW.failure_reason = 'expired' THEN 'expired'
      WHEN NEW.failure_reason = 'logged_out' THEN 'whatsapp_disconnected'
      WHEN NEW.failure_reason IN ('send_error', 'invalid_recipient', 'unsupported_message') THEN 'send_error'
      WHEN NEW.failure_reason IN ('send_interrupted', 'unknown') THEN 'unknown'
      ELSE 'other' END;
  BEGIN
    UPDATE store_messages SET
      status = v_status, error = v_error, version = version + 1, message_id = gen_random_uuid(),
      attempts = 0, next_at = clock_timestamp() + interval '15 seconds', failing_since = NULL,
      code = NULL, field = NULL
      WHERE chat_message_id = NEW.id AND status <> 'sent'
        AND (status, coalesce(error, '')) <> (v_status, coalesce(v_error, ''));
    RETURN NULL;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION on_store_message_status() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "messages_store_status" AFTER UPDATE OF "status" ON "messages"
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.payload ? 'store')
  EXECUTE FUNCTION on_store_message_status();
--> statement-breakpoint
-- A message whose send job was lost, of every tenant: the gateway refuses it after its time, so nobody
-- else would say so. Two minutes of grace for the news of one that left at the last moment.
CREATE FUNCTION expire_store_messages()
  RETURNS TABLE (agency_id uuid, company_id uuid, conversation_id uuid)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    UPDATE messages m SET status = 'failed', failure_reason = 'expired'
    WHERE m.status = 'pending' AND m.id IN (
      SELECT t.chat_message_id FROM store_messages t
      JOIN messages w ON w.id = t.chat_message_id AND w.status = 'pending'
      WHERE t.status = 'queued' AND t.expires_at < now() - interval '2 minutes'
      ORDER BY t.expires_at LIMIT 500)
    RETURNING m.agency_id, m.company_id, m.conversation_id
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION expire_store_messages() FROM PUBLIC;
--> statement-breakpoint
-- As in the migration before, and a store with something to hear of a message it asked for, also while won
-- deals are not sent.
CREATE OR REPLACE FUNCTION stores_to_send()
  RETURNS TABLE (agency_id uuid, company_id uuid, store_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT s.agency_id, s.company_id, s.id
    FROM stores s
    JOIN companies c ON c.id = s.company_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.active
      AND (s.hold_until IS NULL OR s.hold_until <= now())
      AND (
        (s.tell_messages_since IS NOT NULL AND EXISTS (
          SELECT 1 FROM store_messages m
          WHERE m.store_id = s.id AND m.settled_version < m.version
            AND m.next_at <= now() AND m.started_at >= greatest(s.site_since, s.tell_messages_since)))
        OR (s.sending AND (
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
                OR (NOT t.deleted AND store_contact_fits(t.contact_id, s.id)))))))
      )
    ORDER BY s.id
  $fn$;
