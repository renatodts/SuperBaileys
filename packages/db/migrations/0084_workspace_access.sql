ALTER TABLE "company_members" ADD COLUMN "before_master" text;--> statement-breakpoint
CREATE INDEX "audit_log_company_idx" ON "audit_log" USING btree ("company_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "conversations_company_list_idx" ON "conversations" USING btree ("company_id","status","last_message_at");--> statement-breakpoint
CREATE INDEX "invitations_company_idx" ON "invitations" USING btree ("company_id","created_at");--> statement-breakpoint
-- Hand-written from here (118-workspaces-only S3): access is by workspace alone.
ALTER TABLE "company_members" ADD CONSTRAINT "company_members_before_master_check"
  CHECK ("before_master" IN ('none', 'agent'));
--> statement-breakpoint
-- 1. A master becomes an admin of each workspace of their organization, archived ones too.
INSERT INTO "company_members" ("agency_id", "company_id", "user_id", "role", "before_master")
  SELECT c."agency_id", c."id", m."user_id", 'admin', 'none'
  FROM "agency_members" m JOIN "companies" c ON c."agency_id" = m."agency_id"
  ON CONFLICT ("company_id", "user_id") DO UPDATE SET "role" = 'admin', "before_master" = 'agent'
    WHERE "company_members"."role" <> 'admin';
--> statement-breakpoint
-- 2. A blocked organization stays blocked for v0.1.0; its workspaces are archived for this version.
INSERT INTO "audit_log" ("agency_id", "company_id", "actor_name", "action", "target_type", "target_id", "detail")
  SELECT c."agency_id", c."id", 'SuperBaileys', 'company.archived', 'company', c."id",
    jsonb_build_object('name', c."name", 'reason', 'organization_blocked')
  FROM "companies" c JOIN "agencies" a ON a."id" = c."agency_id"
  WHERE a."status" = 'blocked' AND c."status" = 'active';
--> statement-breakpoint
UPDATE "companies" c SET "status" = 'archived', "updated_at" = now() FROM "agencies" a
  WHERE a."id" = c."agency_id" AND a."status" = 'blocked' AND c."status" = 'active';
--> statement-breakpoint
-- 3. Nobody accepts to run an organization any more; the page of the link says so.
UPDATE "invitations" SET "revoked_at" = now()
  WHERE "role" = 'master' AND "accepted_at" IS NULL AND "revoked_at" IS NULL;
--> statement-breakpoint
-- 4. What a request may see: `app.workspace_ids`, set by `withTenant`. The rules by organization stay
-- beside the new ones for v0.1.0, which sets `app.agency_id` and never this one: each version sees only
-- its own scope.
CREATE FUNCTION app_workspace_ids() RETURNS uuid[]
  LANGUAGE sql STABLE
  AS $$ SELECT string_to_array(nullif(current_setting('app.workspace_ids', true), ''), ',')::uuid[] $$;
--> statement-breakpoint
CREATE FUNCTION app_workspace_visible(workspace uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT workspace = ANY (app_workspace_ids()) $$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    EXECUTE format('CREATE POLICY %I ON %I USING (app_workspace_visible(company_id)) WITH CHECK (app_workspace_visible(company_id))',
      t || '_workspace', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE POLICY "companies_workspace" ON "companies"
  USING (app_workspace_visible("id")) WITH CHECK (app_workspace_visible("id"));
--> statement-breakpoint
-- Whether its organization was blocked, and the domain it had, are still read.
CREATE POLICY "agencies_workspace" ON "agencies" FOR SELECT
  USING (EXISTS (SELECT 1 FROM "companies" c
    WHERE c."agency_id" = "agencies"."id" AND app_workspace_visible(c."id")));
--> statement-breakpoint
CREATE POLICY "workspace_ai_hidden_workspace" ON "workspace_ai_hidden"
  USING (app_workspace_visible("workspace_id")) WITH CHECK (app_workspace_visible("workspace_id"));
--> statement-breakpoint
CREATE POLICY "workspace_ai_connections_workspace" ON "workspace_ai_connections" FOR SELECT
  USING (app_workspace_visible("workspace_id"));
--> statement-breakpoint
CREATE POLICY "workspace_ai_connections_workspace_hold" ON "workspace_ai_connections" FOR UPDATE
  USING (app_workspace_visible("workspace_id")) WITH CHECK (false);
--> statement-breakpoint
-- The log loses a person inside the scope of either version.
DO $$
DECLARE
  before text := pg_get_functiondef('anonymize_audit(uuid, uuid[], uuid[], uuid[], text[], text[])'::regprocedure);
  after text;
BEGIN
  after := replace(before, 'v_agency uuid := app_current_agency();',
    'v_agency uuid := (SELECT c.agency_id FROM companies c WHERE c.id = p_company);');
  after := regexp_replace(after, 'IF NOT app_company_visible\(p_company\).*?THEN',
    'IF NOT coalesce(app_workspace_visible(p_company), false)
      AND NOT coalesce(app_company_visible(p_company) AND v_agency = app_current_agency(), false) THEN');
  IF after NOT LIKE '%app_workspace_visible(p_company)%' OR after LIKE '%uuid := app_current_agency()%' THEN
    RAISE EXCEPTION 'anonymize_audit is not as expected';
  END IF;
  EXECUTE after;
END $$;
--> statement-breakpoint
-- 5. What v0.1.0 does with masters is taken in as it writes: they are admins here too.
CREATE FUNCTION legacy_master() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'companies' THEN
      INSERT INTO company_members (agency_id, company_id, user_id, role, before_master)
        SELECT NEW.agency_id, NEW.id, user_id, 'admin', 'none' FROM agency_members
          WHERE agency_id = NEW.agency_id
        ON CONFLICT DO NOTHING;
    ELSIF TG_OP = 'INSERT' THEN
      INSERT INTO company_members (agency_id, company_id, user_id, role, before_master)
        SELECT NEW.agency_id, id, NEW.user_id, 'admin', 'none' FROM companies WHERE agency_id = NEW.agency_id
        ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'admin', before_master = 'agent'
          WHERE company_members.role <> 'admin';
    -- not when an admin who left took the old row along
    ELSIF pg_trigger_depth() = 1 THEN
      DELETE FROM company_members
        WHERE agency_id = OLD.agency_id AND user_id = OLD.user_id AND before_master = 'none';
      UPDATE company_members SET role = 'agent', before_master = NULL
        WHERE agency_id = OLD.agency_id AND user_id = OLD.user_id AND before_master = 'agent';
    END IF;
    RETURN NULL;
  END $$;
--> statement-breakpoint
-- A role somebody sets is theirs from then on: it stays when v0.1.0 takes the master away.
CREATE FUNCTION legacy_seat_set() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
  AS $$ BEGIN NEW.before_master := NULL; RETURN NEW; END $$;
--> statement-breakpoint
CREATE TRIGGER "legacy_seat_set" BEFORE UPDATE OF "role" ON "company_members"
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION legacy_seat_set();
--> statement-breakpoint
CREATE TRIGGER "legacy_master" AFTER INSERT OR DELETE ON "agency_members"
  FOR EACH ROW EXECUTE FUNCTION legacy_master();
--> statement-breakpoint
CREATE TRIGGER "legacy_master" AFTER INSERT ON "companies"
  FOR EACH ROW EXECUTE FUNCTION legacy_master();
--> statement-breakpoint
-- Who leaves in this version, or is an agent now, is no master for v0.1.0 either.
CREATE FUNCTION legacy_admin_left() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    DELETE FROM agency_members m
      WHERE m.agency_id = OLD.agency_id AND m.user_id = OLD.user_id
        AND EXISTS (SELECT 1 FROM companies c WHERE c.id = OLD.company_id);
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "legacy_admin_left" AFTER DELETE ON "company_members"
  -- whatever the role: v0.1.0 lets a master be an agent in one company
  FOR EACH ROW WHEN (current_setting('search_path') = 'public')
  EXECUTE FUNCTION legacy_admin_left();
--> statement-breakpoint
CREATE TRIGGER "legacy_admin_demoted" AFTER UPDATE OF "role" ON "company_members"
  FOR EACH ROW WHEN (OLD.role = 'admin' AND NEW.role <> 'admin' AND current_setting('search_path') = 'public')
  EXECUTE FUNCTION legacy_admin_left();
