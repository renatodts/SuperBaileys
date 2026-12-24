ALTER TABLE "wa_numbers" ADD COLUMN "removing_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "deals_conversation_idx" ON "deals" USING btree ("conversation_id");--> statement-breakpoint
-- Hand-written from here (127-remove-number, AD-147). A number being removed never runs again, whatever version asks:
-- v0.1.0 does not know the column, and a number it started would lose what it received since.
CREATE FUNCTION refuse_removed_number() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN
    RAISE check_violation USING MESSAGE = 'the number is being removed';
  END $$;
--> statement-breakpoint
CREATE TRIGGER "wa_numbers_removing" BEFORE UPDATE ON "wa_numbers"
  FOR EACH ROW WHEN (OLD.removing_at IS NOT NULL AND (NEW.removing_at IS NULL OR NEW.desired_state = 'running'))
  EXECUTE FUNCTION refuse_removed_number();
--> statement-breakpoint
-- For the worker's sweep: ids only, of every workspace, archived too.
CREATE FUNCTION wa_numbers_to_remove()
  RETURNS TABLE (id uuid, workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT n.id, n.workspace_id FROM wa_numbers n WHERE n.removing_at IS NOT NULL ORDER BY n.removing_at, n.id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION wa_numbers_to_remove() FROM PUBLIC;
