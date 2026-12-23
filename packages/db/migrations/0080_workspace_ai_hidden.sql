CREATE TABLE "workspace_ai_hidden" (
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_ai_hidden_workspace_id_kind_ref_pk" PRIMARY KEY("workspace_id","kind","ref")
);
--> statement-breakpoint
ALTER TABLE "workspace_ai_hidden" ADD CONSTRAINT "workspace_ai_hidden_workspace_id_companies_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Hand-written from here (118-workspaces-only S1): what an agency hid is hidden in each of its
-- workspaces, whose admins change it from now on.
ALTER TABLE "workspace_ai_hidden" ADD CONSTRAINT "workspace_ai_hidden_kind"
  CHECK ("kind" IN ('mcp', 'skill', 'tool'));
--> statement-breakpoint
ALTER TABLE "workspace_ai_hidden" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_ai_hidden" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- `app_company_visible` alone is true for every workspace of the installation when the scope is '*';
-- the row of `companies`, under its own policy, keeps it to the caller's.
CREATE POLICY "workspace_ai_hidden_tenant" ON "workspace_ai_hidden"
  USING (app_company_visible("workspace_id")
    AND EXISTS (SELECT 1 FROM "companies" c WHERE c."id" = "workspace_id"))
  WITH CHECK (app_company_visible("workspace_id")
    AND EXISTS (SELECT 1 FROM "companies" c WHERE c."id" = "workspace_id"));
--> statement-breakpoint
INSERT INTO "workspace_ai_hidden" ("workspace_id", "kind", "ref", "created_at")
  SELECT c."id", h."kind", h."ref", h."created_at"
  FROM "agency_ai_hidden" h JOIN "companies" c ON c."agency_id" = h."agency_id";
--> statement-breakpoint
-- What v0.1.0 changes in `agency_ai_hidden` after this, brought over as it writes.
CREATE FUNCTION legacy_ai_hidden() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO workspace_ai_hidden (workspace_id, kind, ref)
        SELECT id, NEW.kind, NEW.ref FROM companies WHERE agency_id = NEW.agency_id
        ON CONFLICT DO NOTHING;
    ELSE
      DELETE FROM workspace_ai_hidden h USING companies c
        WHERE c.id = h.workspace_id AND c.agency_id = OLD.agency_id
          AND h.kind = OLD.kind AND h.ref = OLD.ref;
    END IF;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "legacy_ai_hidden" AFTER INSERT OR DELETE ON "agency_ai_hidden"
  FOR EACH ROW EXECUTE FUNCTION legacy_ai_hidden();
--> statement-breakpoint
-- A new workspace hides what its organization hid when it came in.
CREATE FUNCTION legacy_ai_hidden_company() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    INSERT INTO workspace_ai_hidden (workspace_id, kind, ref)
      SELECT NEW.id, kind, ref FROM agency_ai_hidden WHERE agency_id = NEW.agency_id
      ON CONFLICT DO NOTHING;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "legacy_ai_hidden_company" AFTER INSERT ON "companies"
  FOR EACH ROW EXECUTE FUNCTION legacy_ai_hidden_company();
--> statement-breakpoint
-- A global item that is gone is hidden nowhere: a list that still names it could not be saved again.
CREATE FUNCTION forget_ai_hidden() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    DELETE FROM workspace_ai_hidden WHERE kind = TG_ARGV[0] AND ref = OLD.id::text;
    DELETE FROM agency_ai_hidden WHERE kind = TG_ARGV[0] AND ref = OLD.id::text;
    RETURN NULL;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "forget_ai_hidden" AFTER DELETE ON "ai_global_mcp_servers"
  FOR EACH ROW EXECUTE FUNCTION forget_ai_hidden('mcp');
--> statement-breakpoint
CREATE TRIGGER "forget_ai_hidden" AFTER DELETE ON "ai_global_skills"
  FOR EACH ROW EXECUTE FUNCTION forget_ai_hidden('skill');
