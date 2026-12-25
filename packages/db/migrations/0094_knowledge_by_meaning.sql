CREATE TABLE "kb_search" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"model" text NOT NULL,
	"base_url" text NOT NULL,
	"space" uuid NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD COLUMN "chunker" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD COLUMN "embedding" "bytea";--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD COLUMN "embedding_space" uuid;--> statement-breakpoint
ALTER TABLE "kb_search" ADD CONSTRAINT "kb_search_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_search_connection_idx" ON "kb_search" USING btree ("connection_id");--> statement-breakpoint
-- Hand-written from here (132-knowledge-by-meaning, AD-152). A workspace searches with a connection it may use; deferred,
-- because erasing a workspace takes its rows in any order.
ALTER TABLE "kb_search" ADD CONSTRAINT "kb_search_connection_fk"
  FOREIGN KEY ("connection_id") REFERENCES "ai_connections" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "kb_search" ADD CONSTRAINT "kb_search_connection_allowed_fk"
  FOREIGN KEY ("workspace_id", "connection_id")
  REFERENCES "workspace_ai_connections" ("workspace_id", "connection_id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "kb_search" ADD CONSTRAINT "kb_search_model_size" CHECK (char_length("model") BETWEEN 1 AND 200);
--> statement-breakpoint
ALTER TABLE "kb_search" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "kb_search" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "kb_search_workspace" ON "kb_search"
  USING (app_workspace_visible("workspace_id")) WITH CHECK (app_workspace_visible("workspace_id"));
--> statement-breakpoint
-- Noise does not compress.
ALTER TABLE "kb_chunks" ALTER COLUMN "embedding" SET STORAGE EXTERNAL;
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_source_check";
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check"
  CHECK ("source" IN ('test', 'bot', 'check', 'transcribe', 'builder', 'embed'));
--> statement-breakpoint
-- For the worker's sweep: ids only, of the active workspaces with passages of older rules or without a vector.
CREATE FUNCTION workspaces_to_index(rules integer)
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT w.id FROM workspaces w
    LEFT JOIN kb_search s ON s.workspace_id = w.id AND (s.retry_at IS NULL OR s.retry_at <= now())
    LEFT JOIN ai_connections c ON c.id = s.connection_id
    WHERE w.status = 'active' AND (
      EXISTS (SELECT 1 FROM kb_chunks k WHERE k.workspace_id = w.id AND k.chunker < rules)
      OR (s.workspace_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM kb_chunks k WHERE k.workspace_id = w.id
          AND (c.base_url <> s.base_url OR k.embedding_space IS DISTINCT FROM s.space))))
    ORDER BY w.id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION workspaces_to_index(integer) FROM PUBLIC;
