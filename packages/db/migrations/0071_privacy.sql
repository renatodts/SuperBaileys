CREATE TABLE "erasures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"person_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"erased_by" uuid,
	"erased_by_name" text NOT NULL,
	"erased_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_deletions" (
	"key" text PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"due_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"passes" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "erasures" ADD CONSTRAINT "erasures_erased_by_users_id_fk" FOREIGN KEY ("erased_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "erasures_company_idx" ON "erasures" USING btree ("company_id","erased_at");--> statement-breakpoint
CREATE INDEX "erasures_contact_idx" ON "erasures" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "erasures_keys_idx" ON "erasures" USING gin ("person_keys");--> statement-breakpoint
CREATE INDEX "file_deletions_due_idx" ON "file_deletions" USING btree ("company_id","due_at");
--> statement-breakpoint
-- Hand-written from here (93-privacy, AD-113): tenant isolation (AD-003), ranges, and the only writer of rows
-- that are already in the audit log. What the runtime role may do with `erasures` is in `roles.ts`.
ALTER TABLE "erasures" ADD CONSTRAINT "erasures_kind_check" CHECK (
  "kind" IN ('request', 'delete', 'retention') AND ("kind" = 'request' OR "person_keys" = '{}')
);
--> statement-breakpoint
ALTER TABLE "erasures" ADD CONSTRAINT "erasures_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "erasures" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "erasures" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "erasures_tenant" ON "erasures"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "file_deletions" ADD CONSTRAINT "file_deletions_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "file_deletions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "file_deletions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "file_deletions_tenant" ON "file_deletions"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- An order whose buyer was erased keeps no contact.
ALTER TABLE "store_orders" DROP CONSTRAINT "store_orders_ranges";
--> statement-breakpoint
ALTER TABLE "store_orders" ADD CONSTRAINT "store_orders_ranges" CHECK (
  "number" > 0 AND "version" > 0
  AND "contact_via" IN ('contact', 'sale', 'phone', 'email', 'created', 'person', 'erased')
  AND ("contact_id" IS NULL OR ("contact_via" IS NOT NULL AND "contact_via" <> 'erased'))
);
--> statement-breakpoint
-- Companies with files to delete, for the worker's sweep: ids only.
CREATE FUNCTION companies_with_files_due()
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT DISTINCT f.agency_id, f.company_id FROM file_deletions f WHERE f.due_at <= clock_timestamp()
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION companies_with_files_due() FROM PUBLIC;
--> statement-breakpoint
-- Takes a person out of the audit log: action, date and actor stay, `detail` becomes {"erased": true}. It
-- refuses while anything it names still exists and when no erasure of the contact was recorded, so it cannot
-- hide what was done to somebody who is still there. `p_contacts[1]` is the contact erased; the others were
-- merged into it. Older rows of records that are gone are found by the phones and names.
CREATE FUNCTION anonymize_audit(
  p_company uuid, p_contacts uuid[], p_deals uuid[], p_conversations uuid[], p_phones text[], p_names text[])
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    v_agency uuid := app_current_agency();
    v_contacts uuid[];
    v_deals uuid[];
    v_conversations uuid[];
    v_names text[];
    v_since timestamptz[];
    v_rows integer;
    v_pairs integer;
  BEGIN
    IF NOT app_company_visible(p_company)
      OR NOT EXISTS (SELECT 1 FROM companies c WHERE c.id = p_company AND c.agency_id = v_agency) THEN
      RAISE EXCEPTION 'anonymize_audit: company not visible' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erasures e WHERE e.company_id = p_company AND e.contact_id = p_contacts[1]) THEN
      RAISE EXCEPTION 'anonymize_audit: no erasure recorded' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM contacts c WHERE c.id = ANY (p_contacts))
      OR EXISTS (SELECT 1 FROM deals d WHERE d.id = ANY (p_deals))
      OR EXISTS (SELECT 1 FROM conversations v WHERE v.id = ANY (p_conversations)) THEN
      RAISE EXCEPTION 'anonymize_audit: the record exists' USING ERRCODE = '42501';
    END IF;

    v_contacts := p_contacts || ARRAY(
      SELECT DISTINCT a.target_id FROM audit_log a
      WHERE a.agency_id = v_agency AND a.company_id = p_company AND a.target_type = 'contact'
        AND a.action <> 'contact.not_duplicate' AND a.detail ->> 'phone' = ANY (p_phones)
        AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.id = a.target_id));
    -- a name finds older rows only when no living contact has it, and only rows written after the contact got
    -- it: a name typed later must not reach what was done before
    SELECT array_agg(s.n), array_agg(s.since) INTO v_names, v_since FROM (
      SELECT n, coalesce((
        SELECT max(a.created_at) FROM audit_log a
        WHERE a.agency_id = v_agency AND a.company_id = p_company AND a.target_type = 'contact'
          AND a.target_id = ANY (v_contacts)
          AND ((a.action = 'contact.create' AND lower(btrim(a.detail ->> 'name')) = n)
            OR (a.action IN ('contact.update', 'contact.import') AND EXISTS (
              SELECT 1 FROM jsonb_path_query(a.detail, 'lax $.changes[*].to') t
              WHERE lower(btrim(t #>> '{}')) = n)))), '-infinity') AS since
      FROM (SELECT DISTINCT lower(btrim(x)) AS n FROM unnest(p_names) x WHERE length(btrim(x)) > 1) typed
      WHERE NOT EXISTS (SELECT 1 FROM contacts c WHERE c.company_id = p_company
        AND n IN (lower(btrim(c.name)), lower(btrim(c.saved_name)), lower(btrim(c.push_name))))) s;
    v_deals := p_deals || ARRAY(
      SELECT DISTINCT a.target_id FROM audit_log a
      WHERE a.agency_id = v_agency AND a.company_id = p_company AND a.target_type = 'deal'
        AND a.action IN ('deal.create', 'deal.delete')
        AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.id = a.target_id)
        AND (a.detail ->> 'contactId' = ANY (v_contacts::text[])
          OR (NOT a.detail ? 'contactId' AND (
            EXISTS (SELECT 1 FROM unnest(p_phones) p WHERE strpos(a.detail ->> 'title', p) > 0)
            -- a first name alone is many people's: only a title that is just that
            OR EXISTS (SELECT 1 FROM unnest(v_names, v_since) s(n, since) WHERE a.created_at >= s.since
              AND (lower(btrim(a.detail ->> 'title')) = n
                OR (n ~ '\s' AND strpos(lower(a.detail ->> 'title'), n) > 0)))))));
    v_conversations := p_conversations || ARRAY(
      SELECT DISTINCT a.target_id FROM audit_log a
      WHERE a.agency_id = v_agency AND a.company_id = p_company AND a.action = 'conversation.start'
        AND (a.detail ->> 'contact' = ANY (p_phones) OR EXISTS (
          SELECT 1 FROM unnest(v_names, v_since) s(n, since)
          WHERE a.created_at >= s.since AND lower(btrim(a.detail ->> 'contact')) = n))
        AND NOT EXISTS (SELECT 1 FROM conversations v WHERE v.id = a.target_id)
        AND NOT EXISTS (SELECT 1 FROM merged_records m WHERE m.old_id = a.target_id));

    UPDATE audit_log a SET detail = '{"erased": true}'
      WHERE a.agency_id = v_agency AND a.company_id = p_company AND a.action <> 'contact.not_duplicate'
        AND ((a.target_type = 'contact' AND a.target_id = ANY (v_contacts))
          OR (a.target_type = 'deal' AND a.target_id = ANY (v_deals))
          OR (a.target_type = 'conversation' AND a.target_id = ANY (v_conversations)));
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    -- "not the same person": the other one is still a contact, and keeps what is theirs
    UPDATE audit_log a SET detail =
        CASE WHEN a.target_id = ANY (v_contacts) THEN (a.detail - 'name' - 'phone') || '{"erased": true}'
          ELSE a.detail END
        || CASE WHEN a.detail -> 'other' ->> 'id' = ANY (v_contacts::text[])
          THEN '{"other": {"erased": true}}'::jsonb ELSE '{}'::jsonb END
      WHERE a.agency_id = v_agency AND a.company_id = p_company AND a.action = 'contact.not_duplicate'
        AND (a.target_id = ANY (v_contacts) OR a.detail -> 'other' ->> 'id' = ANY (v_contacts::text[]));
    GET DIAGNOSTICS v_pairs = ROW_COUNT;
    RETURN v_rows + v_pairs;
  END
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION anonymize_audit(uuid, uuid[], uuid[], uuid[], text[], text[]) FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "privacy_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"contact_id" uuid,
	"kind" text NOT NULL,
	"received_on" date NOT NULL,
	"due_on" date NOT NULL,
	"outcome" text,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "privacy" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "privacy_requests_company_idx" ON "privacy_requests" USING btree ("company_id","due_on");--> statement-breakpoint
CREATE INDEX "privacy_requests_contact_idx" ON "privacy_requests" USING btree ("contact_id");
--> statement-breakpoint
-- Hand-written from here (93-privacy, AD-113): tenant isolation (AD-003), ranges, and a request that outlives
-- its contact.
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_ranges" CHECK (
  "kind" IN ('access', 'copy', 'correction', 'erasure', 'objection', 'other')
  AND "due_on" > "received_on"
  AND ("outcome" IS NULL OR "outcome" IN ('done', 'legal_duty', 'identity', 'repeated'))
  AND ("outcome" IS NULL) = ("closed_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_contact_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE SET NULL ("contact_id");
--> statement-breakpoint
ALTER TABLE "privacy_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "privacy_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "privacy_requests_tenant" ON "privacy_requests"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "retention_months" integer;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "retention_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "retention_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "ai_off" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Hand-written from here (93-privacy S6): the times a company may choose, and the worker's list, ids only.
ALTER TABLE "companies" ADD CONSTRAINT "companies_retention" CHECK (
  ("retention_months" IS NULL OR "retention_months" IN (3, 6, 12, 24, 36, 60))
  AND ("retention_months" IS NULL) = ("retention_from" IS NULL)
);
--> statement-breakpoint
CREATE FUNCTION companies_with_retention_due()
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT c.agency_id, c.id FROM companies c
    WHERE c.retention_months IS NOT NULL AND c.retention_from <= clock_timestamp()
      AND (c.retention_done_at IS NULL OR c.retention_done_at < clock_timestamp() - interval '24 hours')
    ORDER BY c.retention_done_at NULLS FIRST
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION companies_with_retention_due() FROM PUBLIC;
