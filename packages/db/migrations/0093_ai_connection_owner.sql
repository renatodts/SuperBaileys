ALTER TABLE "ai_connections" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_workspace_name_key" ON "ai_connections" USING btree ("workspace_id","name");--> statement-breakpoint
-- Hand-written from here (131-workspace-ai-connections, AD-151). The admins of a workspace write its own connections with
-- the runtime role; one of the platform has no workspace, so no policy lets that role write it.
CREATE POLICY "ai_connections_workspace" ON "ai_connections"
  USING (app_workspace_visible("workspace_id")) WITH CHECK (app_workspace_visible("workspace_id"));
--> statement-breakpoint
-- v0.1.0 knows no owner: its scope never writes one.
CREATE POLICY "ai_connections_company" ON "ai_connections" FOR UPDATE
  USING (app_company_visible("workspace_id")) WITH CHECK (false);
--> statement-breakpoint
-- A connection of a workspace is in the list of that one from the start, and never in another's.
CREATE FUNCTION own_ai_connection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      RAISE check_violation USING MESSAGE = 'an AI connection never changes hands';
    END IF;
    INSERT INTO workspace_ai_connections (workspace_id, connection_id) VALUES (NEW.workspace_id, NEW.id);
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "ai_connections_owned" AFTER INSERT ON "ai_connections"
  FOR EACH ROW WHEN (NEW.workspace_id IS NOT NULL) EXECUTE FUNCTION own_ai_connection();
--> statement-breakpoint
CREATE TRIGGER "ai_connections_owner_kept" AFTER UPDATE ON "ai_connections"
  FOR EACH ROW WHEN (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id) EXECUTE FUNCTION own_ai_connection();
--> statement-breakpoint
CREATE FUNCTION keep_ai_connection_home() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM ai_connections c WHERE c.id = NEW.connection_id AND c.workspace_id <> NEW.workspace_id) THEN
      RAISE check_violation USING MESSAGE = 'the AI connection is of another workspace';
    END IF;
    RETURN NEW;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "workspace_ai_connections_home" BEFORE INSERT OR UPDATE ON "workspace_ai_connections"
  FOR EACH ROW EXECUTE FUNCTION keep_ai_connection_home();
--> statement-breakpoint
-- v0.1.0 finds connections by their organization: one of a workspace gets none, so it never lists it.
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
      IF NEW.workspace_id IS NOT NULL THEN RETURN NEW; END IF;
      -- v0.1.0 finds a connection only through its organization, if there is just one
      SELECT min(id::text)::uuid INTO NEW.agency_id FROM agencies
        WHERE id <> legacy_later_organization() HAVING count(*) = 1;
    ELSE
      SELECT agency_id INTO NEW.agency_id FROM workspaces WHERE id = NEW.workspace_id;
    END IF;
    RETURN NEW;
  END $$;
