-- Hand-written (118-workspaces-only S5): a company is a workspace, in the database too. Names change in
-- `public` and no row is written, but for one column of two small tables.
--
-- v0.1.0 goes on working on this database, while an update runs and after going back to it. It connects with
-- the default search_path, which looks first in a schema named after the role: there, for its two roles, are
-- views and functions with the old names. This version reads `public` alone (`SEARCH_PATH`). The version
-- after drops those schemas and everything called `legacy_`.

-- on a first install the role is made after the migrations
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'superbaileys_app') THEN
    CREATE ROLE superbaileys_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
--> statement-breakpoint
-- What these return changes its name, which a function cannot do in place. They come back below.
DROP FUNCTION anonymize_audit(uuid, uuid[], uuid[], uuid[], text[], text[]);
--> statement-breakpoint
DROP FUNCTION companies_with_files_due();
--> statement-breakpoint
DROP FUNCTION companies_with_retention_due();
--> statement-breakpoint
DROP FUNCTION companies_with_tags();
--> statement-breakpoint
DROP FUNCTION default_brand();
--> statement-breakpoint
DROP FUNCTION expire_store_messages();
--> statement-breakpoint
DROP FUNCTION panel_for_company(uuid);
--> statement-breakpoint
DROP FUNCTION panel_for_host(text);
--> statement-breakpoint
DROP FUNCTION panel_host_held(text, uuid, uuid, boolean);
--> statement-breakpoint
DROP FUNCTION queue_bot_entries();
--> statement-breakpoint
DROP FUNCTION queues_to_distribute();
--> statement-breakpoint
DROP FUNCTION store_for_call(uuid);
--> statement-breakpoint
DROP FUNCTION stores_to_check();
--> statement-breakpoint
DROP FUNCTION stores_to_send();
--> statement-breakpoint
DROP FUNCTION track_store_contact(uuid, uuid, text);
--> statement-breakpoint
DROP FUNCTION user_access(uuid);
--> statement-breakpoint
DROP FUNCTION wa_numbers_to_run();
--> statement-breakpoint
DROP FUNCTION webhook_for_call(uuid);
--> statement-breakpoint
ALTER FUNCTION companies_first_limits() RENAME TO workspaces_first_limits;
--> statement-breakpoint
ALTER FUNCTION legacy_ai_hidden_company() RENAME TO legacy_ai_hidden_workspace;
--> statement-breakpoint
CREATE FUNCTION pg_temp.renamed(old text) RETURNS text LANGUAGE sql IMMUTABLE
  AS $$ SELECT replace(replace(old, 'companies', 'workspaces'), 'company', 'workspace') $$;
--> statement-breakpoint
-- the shape v0.1.0 knows, for its views; `workspace_ai_*` came after it
CREATE TEMP TABLE old_shape ON COMMIT DROP AS
  SELECT c.relname::text AS old_table, pg_temp.renamed(c.relname) AS new_table, a.attnum,
    a.attname::text AS old_column, pg_temp.renamed(a.attname) AS new_column
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relname NOT LIKE 'workspace\_%';
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT old_table, new_table FROM old_shape WHERE old_table <> new_table LOOP
    EXECUTE format('ALTER TABLE %I RENAME TO %I', r.old_table, r.new_table);
  END LOOP;
  FOR r IN SELECT new_table, old_column, new_column FROM old_shape WHERE old_column <> new_column LOOP
    EXECUTE format('ALTER TABLE %I RENAME COLUMN %I TO %I', r.new_table, r.old_column, r.new_column);
  END LOOP;
  -- a constraint takes its index along
  FOR r IN SELECT conrelid::regclass AS t, conname AS n FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace AND conname ~ 'compan' LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.t, r.n, pg_temp.renamed(r.n));
  END LOOP;
  FOR r IN SELECT relname AS n FROM pg_class
      WHERE relkind = 'i' AND relnamespace = 'public'::regnamespace AND relname ~ 'compan' LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', r.n, pg_temp.renamed(r.n));
  END LOOP;
  FOR r IN SELECT polrelid::regclass AS t, polname AS n FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      WHERE c.relnamespace = 'public'::regnamespace AND polname ~ 'compan' LOOP
    EXECUTE format('ALTER POLICY %I ON %s RENAME TO %I', r.n, r.t, pg_temp.renamed(r.n));
  END LOOP;
  FOR r IN SELECT tgrelid::regclass AS t, tgname AS n FROM pg_trigger
      WHERE NOT tgisinternal AND tgname ~ 'compan' LOOP
    EXECUTE format('ALTER TRIGGER %I ON %s RENAME TO %I', r.n, r.t, pg_temp.renamed(r.n));
  END LOOP;
  FOR r IN SELECT typname AS n FROM pg_type
      WHERE typnamespace = 'public'::regnamespace AND typtype = 'e' AND typname ~ 'compan' LOOP
    EXECUTE format('ALTER TYPE %I RENAME TO %I', r.n, pg_temp.renamed(r.n));
  END LOOP;
END $$;
--> statement-breakpoint
-- The body of a function does not follow a rename. From here to `track_store_contact` they are as they were,
-- with the new names.
CREATE OR REPLACE FUNCTION agency_usage(target uuid, probe_email text)
 RETURNS TABLE(companies integer, numbers integer, users integer, pending integer, email_in_agency boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    WITH members AS (
      SELECT user_id FROM agency_members WHERE agency_id = target
      UNION
      SELECT user_id FROM workspace_members WHERE agency_id = target
    ), member_emails AS (
      SELECT lower(u.email) AS email FROM users u JOIN members m ON m.user_id = u.id
    )
    SELECT
      (SELECT count(*)::int FROM workspaces c WHERE c.agency_id = target AND c.status = 'active'),
      (SELECT count(*)::int FROM wa_numbers n WHERE n.agency_id = target),
      (SELECT count(*)::int FROM members),
      (SELECT count(DISTINCT lower(i.email))::int FROM invitations i
        WHERE i.agency_id = target AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          AND i.expires_at > now() AND lower(i.email) NOT IN (SELECT email FROM member_emails)),
      (coalesce(lower(probe_email), '') IN (SELECT email FROM member_emails))
  $$;
--> statement-breakpoint
CREATE FUNCTION anonymize_audit(p_workspace uuid, p_contacts uuid[], p_deals uuid[], p_conversations uuid[], p_phones text[], p_names text[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_agency uuid := (SELECT c.agency_id FROM workspaces c WHERE c.id = p_workspace);
    v_contacts uuid[];
    v_deals uuid[];
    v_conversations uuid[];
    v_names text[];
    v_since timestamptz[];
    v_rows integer;
    v_pairs integer;
  BEGIN
    IF NOT coalesce(app_workspace_visible(p_workspace), false)
      AND NOT coalesce(app_company_visible(p_workspace) AND v_agency = app_current_agency(), false) THEN
      RAISE EXCEPTION 'anonymize_audit: workspace not visible' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erasures e WHERE e.workspace_id = p_workspace AND e.contact_id = p_contacts[1]) THEN
      RAISE EXCEPTION 'anonymize_audit: no erasure recorded' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM contacts c WHERE c.id = ANY (p_contacts))
      OR EXISTS (SELECT 1 FROM deals d WHERE d.id = ANY (p_deals))
      OR EXISTS (SELECT 1 FROM conversations v WHERE v.id = ANY (p_conversations)) THEN
      RAISE EXCEPTION 'anonymize_audit: the record exists' USING ERRCODE = '42501';
    END IF;

    v_contacts := p_contacts || ARRAY(
      SELECT DISTINCT a.target_id FROM audit_log a
      WHERE a.agency_id = v_agency AND a.workspace_id = p_workspace AND a.target_type = 'contact'
        AND a.action <> 'contact.not_duplicate' AND a.detail ->> 'phone' = ANY (p_phones)
        AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.id = a.target_id));
    -- a name finds older rows only when no living contact has it, and only rows written after the contact got
    -- it: a name typed later must not reach what was done before
    SELECT array_agg(s.n), array_agg(s.since) INTO v_names, v_since FROM (
      SELECT n, coalesce((
        SELECT max(a.created_at) FROM audit_log a
        WHERE a.agency_id = v_agency AND a.workspace_id = p_workspace AND a.target_type = 'contact'
          AND a.target_id = ANY (v_contacts)
          AND ((a.action = 'contact.create' AND lower(btrim(a.detail ->> 'name')) = n)
            OR (a.action IN ('contact.update', 'contact.import') AND EXISTS (
              SELECT 1 FROM jsonb_path_query(a.detail, 'lax $.changes[*].to') t
              WHERE lower(btrim(t #>> '{}')) = n)))), '-infinity') AS since
      FROM (SELECT DISTINCT lower(btrim(x)) AS n FROM unnest(p_names) x WHERE length(btrim(x)) > 1) typed
      WHERE NOT EXISTS (SELECT 1 FROM contacts c WHERE c.workspace_id = p_workspace
        AND n IN (lower(btrim(c.name)), lower(btrim(c.saved_name)), lower(btrim(c.push_name))))) s;
    v_deals := p_deals || ARRAY(
      SELECT DISTINCT a.target_id FROM audit_log a
      WHERE a.agency_id = v_agency AND a.workspace_id = p_workspace AND a.target_type = 'deal'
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
      WHERE a.agency_id = v_agency AND a.workspace_id = p_workspace AND a.action = 'conversation.start'
        AND (a.detail ->> 'contact' = ANY (p_phones) OR EXISTS (
          SELECT 1 FROM unnest(v_names, v_since) s(n, since)
          WHERE a.created_at >= s.since AND lower(btrim(a.detail ->> 'contact')) = n))
        AND NOT EXISTS (SELECT 1 FROM conversations v WHERE v.id = a.target_id)
        AND NOT EXISTS (SELECT 1 FROM merged_records m WHERE m.old_id = a.target_id));

    UPDATE audit_log a SET detail = '{"erased": true}'
      WHERE a.agency_id = v_agency AND a.workspace_id = p_workspace AND a.action <> 'contact.not_duplicate'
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
      WHERE a.agency_id = v_agency AND a.workspace_id = p_workspace AND a.action = 'contact.not_duplicate'
        AND (a.target_id = ANY (v_contacts) OR a.detail -> 'other' ->> 'id' = ANY (v_contacts::text[]));
    GET DIAGNOSTICS v_pairs = ROW_COUNT;
    RETURN v_rows + v_pairs;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION workspaces_first_limits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
BEGIN
  IF NEW.limits = '{}' THEN NEW.limits := limits_of_agency(NEW.agency_id); END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION workspaces_with_files_due()
 RETURNS TABLE(agency_id uuid, workspace_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT f.agency_id, f.workspace_id FROM file_deletions f WHERE f.due_at <= clock_timestamp()
  $$;
--> statement-breakpoint
CREATE FUNCTION workspaces_with_retention_due()
 RETURNS TABLE(agency_id uuid, workspace_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT c.agency_id, c.id FROM workspaces c
    WHERE c.retention_months IS NOT NULL AND c.retention_from <= clock_timestamp()
      AND (c.retention_done_at IS NULL OR c.retention_done_at < clock_timestamp() - interval '24 hours')
    ORDER BY c.retention_done_at NULLS FIRST
  $$;
--> statement-breakpoint
CREATE FUNCTION workspaces_with_tags()
 RETURNS TABLE(agency_id uuid, workspace_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT c.agency_id, c.id
    FROM workspaces c
    JOIN agencies a ON a.id = c.agency_id AND a.status = 'active'
    WHERE c.status = 'active' AND (SELECT count(*) FROM tags t WHERE t.workspace_id = c.id) > 1
    ORDER BY c.id
  $$;
--> statement-breakpoint
CREATE FUNCTION default_brand()
 RETURNS TABLE(branding jsonb, agency_id uuid, workspace_id uuid, workspace_name text, workspace_branding jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT s.branding, w.agency_id, w.id, w.name, w.branding
    FROM instance_settings s
    LEFT JOIN LATERAL (
      SELECT c.agency_id, c.id, c.name, c.branding
      FROM workspaces c JOIN agencies a ON a.id = c.agency_id
      WHERE s.mode = 'individual' AND c.status = 'active' AND a.status = 'active'
      ORDER BY c.created_at, c.id LIMIT 1
    ) w ON true
    WHERE s.id = 1
  $$;
--> statement-breakpoint
CREATE FUNCTION expire_store_messages()
 RETURNS TABLE(agency_id uuid, workspace_id uuid, conversation_id uuid)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    UPDATE messages m SET status = 'failed', failure_reason = 'expired'
    WHERE m.status = 'pending' AND m.id IN (
      SELECT t.chat_message_id FROM store_messages t
      JOIN messages w ON w.id = t.chat_message_id AND w.status = 'pending'
      WHERE t.status = 'queued' AND t.expires_at < now() - interval '2 minutes'
      ORDER BY t.expires_at LIMIT 500)
    RETURNING m.agency_id, m.workspace_id, m.conversation_id
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION legacy_admin_left()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    DELETE FROM agency_members m
      WHERE m.agency_id = OLD.agency_id AND m.user_id = OLD.user_id
        AND EXISTS (SELECT 1 FROM workspaces c WHERE c.id = OLD.workspace_id);
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION legacy_ai_connection()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    INSERT INTO workspace_ai_connections (workspace_id, connection_id)
      VALUES (NEW.workspace_id, NEW.connection_id) ON CONFLICT DO NOTHING;
    RETURN NEW;
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION legacy_ai_hidden()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO workspace_ai_hidden (workspace_id, kind, ref)
        SELECT id, NEW.kind, NEW.ref FROM workspaces WHERE agency_id = NEW.agency_id
        ON CONFLICT DO NOTHING;
    ELSE
      DELETE FROM workspace_ai_hidden h USING workspaces c
        WHERE c.id = h.workspace_id AND c.agency_id = OLD.agency_id
          AND h.kind = OLD.kind AND h.ref = OLD.ref;
    END IF;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION legacy_ai_hidden_workspace()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    INSERT INTO workspace_ai_hidden (workspace_id, kind, ref)
      SELECT NEW.id, kind, ref FROM agency_ai_hidden WHERE agency_id = NEW.agency_id
      ON CONFLICT DO NOTHING;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION legacy_master()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'workspaces' THEN
      INSERT INTO workspace_members (agency_id, workspace_id, user_id, role, before_master)
        SELECT NEW.agency_id, NEW.id, user_id, 'admin', 'none' FROM agency_members
          WHERE agency_id = NEW.agency_id
        ON CONFLICT DO NOTHING;
    ELSIF TG_OP = 'INSERT' THEN
      INSERT INTO workspace_members (agency_id, workspace_id, user_id, role, before_master)
        SELECT NEW.agency_id, id, NEW.user_id, 'admin', 'none' FROM workspaces WHERE agency_id = NEW.agency_id
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'admin', before_master = 'agent'
          WHERE workspace_members.role <> 'admin';
    -- not when an admin who left took the old row along
    ELSIF pg_trigger_depth() = 1 THEN
      DELETE FROM workspace_members
        WHERE agency_id = OLD.agency_id AND user_id = OLD.user_id AND before_master = 'none';
      UPDATE workspace_members SET role = 'agent', before_master = NULL
        WHERE agency_id = OLD.agency_id AND user_id = OLD.user_id AND before_master = 'agent';
    END IF;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION legacy_organization()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'workspaces' THEN
      INSERT INTO agencies (id, name, slug)
        VALUES (legacy_later_organization(), 'SuperBaileys', 'workspaces-since-update')
        ON CONFLICT DO NOTHING;
      NEW.agency_id := legacy_later_organization();
    ELSIF TG_TABLE_NAME = 'ai_connections' THEN
      -- v0.1.0 finds a connection only through its organization, if there is just one
      SELECT min(id::text)::uuid INTO NEW.agency_id FROM agencies
        WHERE id <> legacy_later_organization() HAVING count(*) = 1;
    ELSE
      SELECT agency_id INTO NEW.agency_id FROM workspaces WHERE id = NEW.workspace_id;
    END IF;
    RETURN NEW;
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION on_sale_link_sent()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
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
        AND r.agency_id = NEW.agency_id AND r.workspace_id = NEW.workspace_id
        AND s.id = r.store_id AND r.started_at >= s.site_since
        -- one written for the store of another address; a minute for clocks that differ
        AND NEW.created_at >= r.started_at - interval '1 minute';
    RETURN NULL;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION on_store_contact()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_contact uuid;
    v_workspace uuid;
  BEGIN
    IF TG_TABLE_NAME = 'contacts' THEN
      PERFORM track_store_contact(OLD.id, OLD.workspace_id, 'changed');
    ELSIF TG_TABLE_NAME = 'deal_items' THEN
      SELECT contact_id, workspace_id INTO v_contact, v_workspace
        FROM deals WHERE id = NEW.deal_id AND status = 'won';
      IF FOUND THEN PERFORM track_store_contact(v_contact, v_workspace, 'bought'); END IF;
    ELSE
      PERFORM track_store_contact(NEW.contact_id, NEW.workspace_id, 'bought');
    END IF;
    RETURN NULL;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION on_store_conversation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP <> 'INSERT' AND OLD.contact_id IS NOT NULL THEN
      PERFORM track_store_contact(OLD.contact_id, OLD.workspace_id, 'changed');
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.contact_id IS NOT NULL THEN
      PERFORM track_store_contact(NEW.contact_id, NEW.workspace_id, 'changed');
    END IF;
    RETURN NULL;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION panel_domain_unique()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
DECLARE
  live text := lower(NEW.domain);
  claim text := lower(NEW.domain_setup->'claim'->>'domain');
  old_live text;
  old_claim text;
  agency uuid;
  workspace uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_live := lower(OLD.domain);
    old_claim := lower(OLD.domain_setup->'claim'->>'domain');
  END IF;
  IF TG_TABLE_NAME = 'agencies' THEN agency := NEW.id; ELSE workspace := NEW.id; END IF;
  IF live IS NOT NULL AND live IS DISTINCT FROM old_live THEN
    PERFORM pg_advisory_xact_lock(hashtext('panel_domain'), hashtext(live));
    -- a host it had registered goes live whoever registered it later: the caller asks for the proof
    IF panel_host_held(live, agency, workspace, live IS DISTINCT FROM old_claim) THEN
      RAISE EXCEPTION 'domain in use' USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  IF claim IS NOT NULL AND claim IS DISTINCT FROM old_claim THEN
    PERFORM pg_advisory_xact_lock(hashtext('panel_domain'), hashtext(claim));
    IF panel_host_held(claim, agency, workspace, true) THEN
      RAISE EXCEPTION 'domain in use' USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION panel_for_workspace(target uuid)
 RETURNS TABLE(agency_id uuid, workspace_id uuid, workspace_name text, workspace_branding jsonb, agency_branding jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT a.id, c.id, c.name, c.branding, a.branding
    FROM workspaces c JOIN agencies a ON a.id = c.agency_id WHERE c.id = target
  $$;
--> statement-breakpoint
CREATE FUNCTION panel_for_host(target_host text)
 RETURNS TABLE(agency_id uuid, workspace_id uuid, workspace_name text, workspace_branding jsonb, agency_branding jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT a.id, c.id, c.name, c.branding, a.branding
    FROM workspaces c JOIN agencies a ON a.id = c.agency_id
    WHERE lower(c.domain) = lower(target_host)
    UNION ALL
    SELECT a.id, NULL::uuid, NULL::text, NULL::jsonb, a.branding
    FROM agencies a WHERE lower(a.domain) = lower(target_host)
  $$;
--> statement-breakpoint
CREATE FUNCTION panel_host_held(host text, but_agency uuid, but_workspace uuid, claims boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (
    SELECT 1 FROM (
      SELECT a.domain, a.domain_setup->'claim' AS claim FROM agencies a
      WHERE a.id IS DISTINCT FROM but_agency
      UNION ALL
      SELECT c.domain, c.domain_setup->'claim' FROM workspaces c
      WHERE c.id IS DISTINCT FROM but_workspace
    ) p
    WHERE lower(p.domain) = host
      -- both are ISO 8601 in UTC, so their text sorts as their time
      OR (claims AND lower(p.claim->>'domain') = host
        AND greatest(p.claim->>'at', p.claim->>'verifiedAt')
          > to_char(now() AT TIME ZONE 'UTC' - interval '7 days', 'YYYY-MM-DD"T"HH24:MI:SS'))
  ) $$;
--> statement-breakpoint
CREATE FUNCTION queue_bot_entries()
 RETURNS TABLE(agency_id uuid, workspace_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT c.agency_id, c.id
    FROM workspaces c
    JOIN agencies a ON a.id = c.agency_id AND a.status = 'active'
    WHERE c.status = 'active' AND EXISTS (
      SELECT 1 FROM conversations v
      WHERE v.workspace_id = c.id AND v.queue_bot_at IS NOT NULL AND v.status = 'waiting'
    )
    ORDER BY c.id
  $$;
--> statement-breakpoint
CREATE FUNCTION queues_to_distribute()
 RETURNS TABLE(agency_id uuid, workspace_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT c.agency_id, c.id
    FROM workspaces c
    JOIN agencies a ON a.id = c.agency_id AND a.status = 'active'
    WHERE c.status = 'active' AND (
      EXISTS (
        SELECT 1 FROM queues q
        JOIN conversations v ON v.queue_id = q.id AND v.status = 'waiting'
        WHERE q.workspace_id = c.id AND q.auto_assign
      )
      OR EXISTS (
        SELECT 1 FROM conversations v
        WHERE v.workspace_id = c.id AND v.auto_assigned_at IS NOT NULL
      )
    )
    ORDER BY c.id
  $$;
--> statement-breakpoint
CREATE FUNCTION store_for_call(target uuid)
 RETURNS TABLE(agency_id uuid, workspace_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT s.agency_id, s.workspace_id
    FROM stores s
    JOIN workspaces c ON c.id = s.workspace_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.id = target
  $$;
--> statement-breakpoint
CREATE FUNCTION stores_to_check()
 RETURNS TABLE(agency_id uuid, workspace_id uuid, store_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT s.agency_id, s.workspace_id, s.id
    FROM stores s
    JOIN workspaces c ON c.id = s.workspace_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.active AND s.orders_due_at <= clock_timestamp()
    ORDER BY s.orders_due_at, s.id
  $$;
--> statement-breakpoint
CREATE FUNCTION stores_to_send()
 RETURNS TABLE(agency_id uuid, workspace_id uuid, store_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT s.agency_id, s.workspace_id, s.id
    FROM stores s
    JOIN workspaces c ON c.id = s.workspace_id AND c.status = 'active'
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
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tls_allowed_for_host(target_host text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (
    SELECT 1 FROM (
      SELECT a.domain, a.domain_setup FROM agencies a WHERE a.status = 'active'
      UNION ALL
      SELECT c.domain, c.domain_setup FROM workspaces c JOIN agencies a ON a.id = c.agency_id
      WHERE a.status = 'active' AND c.status = 'active'
    ) p
    WHERE lower(p.domain) = lower(target_host)
      OR (p.domain_setup->'claim'->>'domain' = lower(target_host)
        AND p.domain_setup->'claim'->>'verifiedAt' IS NOT NULL)
  ) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION track_deal_sale()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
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
        INSERT INTO deal_sales (deal_id, agency_id, workspace_id, store_id, shape, terms_shape, won, next_at, started_at)
          VALUES (v_deal, d.agency_id, d.workspace_id, s.id, v_shape, v_terms, true, clock_timestamp(), clock_timestamp());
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
  $$;
--> statement-breakpoint
CREATE FUNCTION track_store_contact(target uuid, workspace uuid, why text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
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
    SELECT * INTO s FROM stores WHERE workspace_id = workspace ORDER BY created_at, id LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    v_current := v_current AND r.store_id = s.id AND r.started_at >= s.site_since;
    IF why = 'changed' AND NOT v_current THEN RETURN; END IF;
    SELECT * INTO c FROM contacts WHERE id = target AND workspace_id = workspace;
    IF NOT FOUND THEN
      IF NOT v_current OR r.deleted THEN RETURN; END IF;
      UPDATE store_contacts SET
        version = version + 1, shape = 'deleted', deleted = true, message_id = gen_random_uuid(),
        attempts = 0, next_at = clock_timestamp(), failing_since = NULL, code = NULL, field = NULL
        WHERE contact_id = target;
      IF r.tried_at IS NOT NULL THEN
        SELECT new_id INTO v_heir FROM merged_records WHERE old_id = target AND kind = 'contact';
        IF FOUND THEN PERFORM track_store_contact(v_heir, workspace, 'known'); END IF;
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
        (contact_id, agency_id, workspace_id, store_id, shape, next_at, started_at, tried_at)
      VALUES (target, c.agency_id, c.workspace_id, s.id, v_shape, clock_timestamp(), clock_timestamp(),
        CASE WHEN why = 'known' THEN clock_timestamp() END)
      ON CONFLICT (contact_id) DO UPDATE SET
        store_id = EXCLUDED.store_id, version = t.version + 1, accepted_version = 0, shape = EXCLUDED.shape,
        message_id = gen_random_uuid(), attempts = 0, next_at = EXCLUDED.next_at,
        failing_since = NULL, tried_at = EXCLUDED.tried_at, code = NULL, field = NULL,
        started_at = EXCLUDED.started_at
      WHERE t.store_id <> s.id OR t.started_at < s.site_since;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION user_access(target uuid)
 RETURNS TABLE(agency_id uuid, agency_name text, workspace_id uuid, workspace_name text, role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT a.id, a.name, NULL::uuid, NULL::text, 'master'
    FROM agency_members am JOIN agencies a ON a.id = am.agency_id
    WHERE am.user_id = target AND a.status = 'active'
    UNION ALL
    SELECT a.id, a.name, c.id, c.name, cm.role::text
    FROM workspace_members cm
    JOIN workspaces c ON c.id = cm.workspace_id
    JOIN agencies a ON a.id = cm.agency_id
    WHERE cm.user_id = target AND a.status = 'active' AND c.status = 'active'
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION user_outside_agency(target uuid, agency uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM users WHERE id = target AND is_super_admin)
      OR EXISTS (SELECT 1 FROM agency_members WHERE user_id = target AND agency_id <> agency)
      OR EXISTS (SELECT 1 FROM workspace_members WHERE user_id = target AND agency_id <> agency)
  $$;
--> statement-breakpoint
CREATE FUNCTION wa_numbers_to_run()
 RETURNS TABLE(id uuid, agency_id uuid, workspace_id uuid, desired_state wa_desired_state, desired_version integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT n.id, n.agency_id, n.workspace_id, n.desired_state, n.desired_version
    FROM wa_numbers n
    JOIN agencies a ON a.id = n.agency_id
    JOIN workspaces c ON c.id = n.workspace_id
    WHERE n.desired_state <> 'stopped' AND a.status = 'active' AND c.status = 'active'
    ORDER BY n.created_at
  $$;
--> statement-breakpoint
CREATE FUNCTION webhook_for_call(target uuid)
 RETURNS TABLE(agency_id uuid, workspace_id uuid, secret_hash bytea)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
  AS $$
    SELECT w.agency_id, w.workspace_id, w.secret_hash
    FROM bot_webhooks w
    JOIN workspaces c ON c.id = w.workspace_id AND c.status = 'active'
    JOIN agencies a ON a.id = w.agency_id AND a.status = 'active'
    WHERE w.id = target
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION anonymize_audit(uuid, uuid[], uuid[], uuid[], text[], text[]),
  workspaces_with_files_due(),
  workspaces_with_retention_due(),
  workspaces_with_tags(),
  default_brand(),
  expire_store_messages(),
  panel_for_workspace(uuid),
  panel_for_host(text),
  panel_host_held(text, uuid, uuid, boolean),
  queue_bot_entries(),
  queues_to_distribute(),
  store_for_call(uuid),
  stores_to_check(),
  stores_to_send(),
  track_store_contact(uuid, uuid, text),
  user_access(uuid),
  wa_numbers_to_run(),
  webhook_for_call(uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION anonymize_audit(uuid, uuid[], uuid[], uuid[], text[], text[]),
  workspaces_with_files_due(),
  workspaces_with_retention_due(),
  workspaces_with_tags(),
  default_brand(),
  expire_store_messages(),
  panel_for_workspace(uuid),
  panel_for_host(text),
  queue_bot_entries(),
  queues_to_distribute(),
  store_for_call(uuid),
  stores_to_check(),
  stores_to_send(),
  user_access(uuid),
  wa_numbers_to_run(),
  webhook_for_call(uuid)
  TO superbaileys_app;
--> statement-breakpoint
-- v0.1.0 groups these two by their primary key and reads the other columns, which a view does not allow. They
-- keep the old column beside the new one, and have no view.
CREATE FUNCTION legacy_company_id() RETURNS trigger LANGUAGE plpgsql
  AS $$ BEGIN
    NEW.workspace_id := coalesce(NEW.workspace_id, NEW.company_id);
    NEW.company_id := NEW.workspace_id;
    RETURN NEW;
  END $$;
--> statement-breakpoint
ALTER TABLE "queues" ADD COLUMN "company_id" uuid;
--> statement-breakpoint
UPDATE "queues" SET "company_id" = "workspace_id";
--> statement-breakpoint
CREATE TRIGGER "legacy_company_id" BEFORE INSERT OR UPDATE ON "queues"
  FOR EACH ROW EXECUTE FUNCTION legacy_company_id();
--> statement-breakpoint
ALTER TABLE "tag_suggestions" ADD COLUMN "company_id" uuid;
--> statement-breakpoint
UPDATE "tag_suggestions" SET "company_id" = "workspace_id";
--> statement-breakpoint
CREATE TRIGGER "legacy_company_id" BEFORE INSERT OR UPDATE ON "tag_suggestions"
  FOR EACH ROW EXECUTE FUNCTION legacy_company_id();
--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_queues_name_key" ON queues USING btree (company_id, lower(name));
--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_tag_suggestions_company_key" ON tag_suggestions USING btree (company_id, name_key);
--> statement-breakpoint
DELETE FROM old_shape WHERE old_table IN ('queues', 'tag_suggestions');
--> statement-breakpoint
DO $$
DECLARE
  s text;
  r record;
BEGIN
  FOREACH s IN ARRAY ARRAY[current_user::text, 'superbaileys_app'] LOOP
    EXECUTE format('CREATE SCHEMA %I', s);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO superbaileys_app', s);
    -- what has no schema below is made in this one
    PERFORM set_config('search_path', quote_ident(s), true);
    FOR r IN SELECT old_table, new_table,
        string_agg(format('%I AS %I', new_column, old_column), ', ' ORDER BY attnum) AS columns
      FROM old_shape GROUP BY 1, 2
      HAVING bool_or(old_table <> new_table OR old_column <> new_column) LOOP
      -- as who asks, so that the policies hold; an erasure reads when a message was written (`xmin`)
      EXECUTE format('CREATE VIEW %I WITH (security_invoker = true) AS SELECT %s FROM public.%I', r.old_table,
        r.columns || CASE WHEN r.old_table = 'messages' THEN ', xmin' ELSE '' END, r.new_table);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO superbaileys_app', r.old_table);
    END LOOP;
    REVOKE UPDATE, DELETE ON audit_log, erasures FROM superbaileys_app;
    REVOKE INSERT, UPDATE, DELETE ON ai_settings, ai_global_mcp_servers FROM superbaileys_app;

    CREATE FUNCTION companies_with_files_due()
      RETURNS TABLE(agency_id uuid, company_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.workspaces_with_files_due() $f$;
    CREATE FUNCTION companies_with_retention_due()
      RETURNS TABLE(agency_id uuid, company_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.workspaces_with_retention_due() $f$;
    CREATE FUNCTION companies_with_tags()
      RETURNS TABLE(agency_id uuid, company_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.workspaces_with_tags() $f$;
    CREATE FUNCTION expire_store_messages()
      RETURNS TABLE(agency_id uuid, company_id uuid, conversation_id uuid)
      LANGUAGE sql VOLATILE AS $f$ SELECT * FROM public.expire_store_messages() $f$;
    CREATE FUNCTION panel_for_company(target uuid)
      RETURNS TABLE(agency_id uuid, company_id uuid, company_name text, company_branding jsonb, agency_branding jsonb)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.panel_for_workspace(target) $f$;
    CREATE FUNCTION panel_for_host(target_host text)
      RETURNS TABLE(agency_id uuid, company_id uuid, company_name text, company_branding jsonb, agency_branding jsonb)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.panel_for_host(target_host) $f$;
    CREATE FUNCTION queue_bot_entries()
      RETURNS TABLE(agency_id uuid, company_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.queue_bot_entries() $f$;
    CREATE FUNCTION queues_to_distribute()
      RETURNS TABLE(agency_id uuid, company_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.queues_to_distribute() $f$;
    CREATE FUNCTION store_for_call(target uuid)
      RETURNS TABLE(agency_id uuid, company_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.store_for_call(target) $f$;
    CREATE FUNCTION stores_to_check()
      RETURNS TABLE(agency_id uuid, company_id uuid, store_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.stores_to_check() $f$;
    CREATE FUNCTION stores_to_send()
      RETURNS TABLE(agency_id uuid, company_id uuid, store_id uuid)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.stores_to_send() $f$;
    CREATE FUNCTION user_access(target uuid)
      RETURNS TABLE(agency_id uuid, agency_name text, company_id uuid, company_name text, role text)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.user_access(target) $f$;
    CREATE FUNCTION wa_numbers_to_run()
      RETURNS TABLE(id uuid, agency_id uuid, company_id uuid, desired_state public.wa_desired_state, desired_version integer)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.wa_numbers_to_run() $f$;
    CREATE FUNCTION webhook_for_call(target uuid)
      RETURNS TABLE(agency_id uuid, company_id uuid, secret_hash bytea)
      LANGUAGE sql STABLE AS $f$ SELECT * FROM public.webhook_for_call(target) $f$;

    -- these take a row, and a row of `contacts` here is one of the view
    CREATE FUNCTION store_contact_view(c contacts, email_field text, panel_origin text)
      RETURNS jsonb LANGUAGE sql STABLE AS $f$
        SELECT public.store_contact_view(p, email_field, panel_origin) FROM public.contacts p WHERE p.id = c.id $f$;
    CREATE FUNCTION store_contact_view(c contacts, email_field text)
      RETURNS jsonb LANGUAGE sql STABLE AS $f$
        SELECT public.store_contact_view(p, email_field) FROM public.contacts p WHERE p.id = c.id $f$;
  END LOOP;
  PERFORM set_config('search_path', 'public', true);
END $$;
--> statement-breakpoint
-- v0.1.0 gives the runtime role everything in `public` as it starts, and takes back what this role may only
-- read through the names above, so not in the tables themselves. The tables refuse it on their own.
CREATE FUNCTION runtime_read_only() RETURNS trigger LANGUAGE plpgsql
  AS $$ BEGIN
    IF current_user = 'superbaileys_app' THEN
      RAISE insufficient_privilege USING MESSAGE = format('%s is read only for the runtime role', TG_TABLE_NAME);
    END IF;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION runtime_read_only();
--> statement-breakpoint
CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "erasures"
  FOR EACH STATEMENT EXECUTE FUNCTION runtime_read_only();
--> statement-breakpoint
CREATE TRIGGER "read_only" BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "ai_settings"
  FOR EACH STATEMENT EXECUTE FUNCTION runtime_read_only();
--> statement-breakpoint
CREATE TRIGGER "read_only" BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "ai_global_skills"
  FOR EACH STATEMENT EXECUTE FUNCTION runtime_read_only();
--> statement-breakpoint
CREATE TRIGGER "read_only" BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "ai_global_mcp_servers"
  FOR EACH STATEMENT EXECUTE FUNCTION runtime_read_only();
--> statement-breakpoint
CREATE TRIGGER "read_only" BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "instance_settings"
  FOR EACH STATEMENT EXECUTE FUNCTION runtime_read_only();
