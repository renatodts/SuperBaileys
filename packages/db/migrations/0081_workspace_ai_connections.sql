CREATE TABLE "workspace_ai_connections" (
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_ai_connections_workspace_id_connection_id_pk" PRIMARY KEY("workspace_id","connection_id")
);
--> statement-breakpoint
ALTER TABLE "ai_connections" DROP CONSTRAINT "ai_connections_agency_id_agencies_id_fk";
--> statement-breakpoint
ALTER TABLE "ai_connections" ALTER COLUMN "agency_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_ai_connections" ADD CONSTRAINT "workspace_ai_connections_workspace_id_companies_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_ai_connections" ADD CONSTRAINT "workspace_ai_connections_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_ai_connections_connection_idx" ON "workspace_ai_connections" USING btree ("connection_id");--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Hand-written from here (118-workspaces-only S1): a connection belongs to the platform and is
-- allowed to the workspaces that used it, and to no other.
ALTER TABLE "ai_agents" DROP CONSTRAINT "ai_agents_connection_agency_fk";
--> statement-breakpoint
ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_connection_fk"
  FOREIGN KEY ("connection_id") REFERENCES "ai_connections" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_transcription" DROP CONSTRAINT "ai_transcription_connection_agency_fk";
--> statement-breakpoint
ALTER TABLE "ai_transcription" ADD CONSTRAINT "ai_transcription_connection_fk"
  FOREIGN KEY ("connection_id") REFERENCES "ai_connections" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_connection_agency_fk";
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_connection_fk"
  FOREIGN KEY ("connection_id") REFERENCES "ai_connections" ("id") ON DELETE SET NULL;
--> statement-breakpoint
INSERT INTO "workspace_ai_connections" ("workspace_id", "connection_id")
  SELECT "company_id", "connection_id" FROM "ai_agents"
  UNION
  SELECT "company_id", "connection_id" FROM "ai_transcription";
--> statement-breakpoint
-- Deferred, because erasing a workspace takes its agents and what it may use in any order.
ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_connection_allowed_fk"
  FOREIGN KEY ("company_id", "connection_id")
  REFERENCES "workspace_ai_connections" ("workspace_id", "connection_id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "ai_transcription" ADD CONSTRAINT "ai_transcription_connection_allowed_fk"
  FOREIGN KEY ("company_id", "connection_id")
  REFERENCES "workspace_ai_connections" ("workspace_id", "connection_id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- Two organizations may have named theirs alike: each gets the name of its organization after it,
-- and a number while that one is taken too.
DO $$
DECLARE
  x record;
  base text;
  free text;
  n int;
BEGIN
  FOR x IN
    SELECT c."id", c."name", a."name" AS agency FROM "ai_connections" c
      JOIN "agencies" a ON a."id" = c."agency_id"
      WHERE EXISTS (SELECT 1 FROM "ai_connections" y WHERE y."name" = c."name" AND y."id" <> c."id")
      ORDER BY c."created_at", c."id"
  LOOP
    base := left(x."name", 25) || ' (' || left(x.agency, 25) || ')';
    free := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM "ai_connections" y WHERE y."name" = free AND y."id" <> x."id") LOOP
      n := n + 1;
      free := base || ' ' || n;
    END LOOP;
    UPDATE "ai_connections" SET "name" = free WHERE "id" = x."id";
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "workspace_ai_connections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_ai_connections" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The runtime role only reads: the super-admin allows, through the owner connection.
CREATE POLICY "workspace_ai_connections_read" ON "workspace_ai_connections" FOR SELECT
  USING (app_company_visible("workspace_id")
    AND EXISTS (SELECT 1 FROM "companies" c WHERE c."id" = "workspace_ai_connections"."workspace_id"));
--> statement-breakpoint
-- `FOR SHARE` asks for the right to update; no update passes the check.
CREATE POLICY "workspace_ai_connections_hold" ON "workspace_ai_connections" FOR UPDATE
  USING (app_company_visible("workspace_id")
    AND EXISTS (SELECT 1 FROM "companies" c WHERE c."id" = "workspace_ai_connections"."workspace_id"))
  WITH CHECK (false);
--> statement-breakpoint
-- Beside "ai_connections_tenant", which the version before needs.
CREATE POLICY "ai_connections_allowed" ON "ai_connections" FOR SELECT
  USING (EXISTS (SELECT 1 FROM "workspace_ai_connections" w WHERE w."connection_id" = "ai_connections"."id"));
--> statement-breakpoint
-- v0.1.0 knows no list: what it saves on a connection is allowed as it saves. This version asks
-- the list first and reads `public` alone (AD-138), which tells the two apart.
CREATE FUNCTION legacy_ai_connection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    INSERT INTO workspace_ai_connections (workspace_id, connection_id)
      VALUES (NEW.company_id, NEW.connection_id) ON CONFLICT DO NOTHING;
    RETURN NEW;
  END $$;
--> statement-breakpoint
CREATE TRIGGER "legacy_ai_connection" BEFORE INSERT OR UPDATE OF "connection_id" ON "ai_agents"
  FOR EACH ROW WHEN (current_setting('search_path') <> 'public')
  EXECUTE FUNCTION legacy_ai_connection();
--> statement-breakpoint
CREATE TRIGGER "legacy_ai_connection" BEFORE INSERT OR UPDATE OF "connection_id" ON "ai_transcription"
  FOR EACH ROW WHEN (current_setting('search_path') <> 'public')
  EXECUTE FUNCTION legacy_ai_connection();
