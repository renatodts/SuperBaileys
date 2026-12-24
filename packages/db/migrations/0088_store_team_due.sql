ALTER TABLE "stores" ADD COLUMN "team_due_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Hand-written from here (122-store-people S4, AD-143): stores whose team is to be read now, ids only, of
-- active tenants.
CREATE FUNCTION stores_to_read_team()
  RETURNS TABLE (workspace_id uuid, store_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.workspace_id, s.id
    FROM stores s
    JOIN workspaces c ON c.id = s.workspace_id AND c.status = 'active'
    JOIN agencies a ON a.id = s.agency_id AND a.status = 'active'
    WHERE s.active AND s.team_due_at <= clock_timestamp()
    ORDER BY s.team_due_at, s.id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stores_to_read_team() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION stores_to_read_team() TO superbaileys_app;
