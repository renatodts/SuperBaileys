-- Hand-written (118-workspaces-only S4). The code knows no organization any more, so its tables and columns
-- left the schema of the code. The database keeps them for v0.1.0, which reads them and keeps running while
-- the update runs, or after going back to it: a trigger fills them as this version writes.

-- Where v0.1.0 finds the companies made since: an organization with no master, so that going back to it
-- opens none of them to anyone. No screen shows it.
CREATE FUNCTION legacy_later_organization() RETURNS uuid
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT '00000000-0000-4000-8000-0000000000ff'::uuid $$;
--> statement-breakpoint
-- As the owner, so that a row outside the scope of its writer is refused by its policy, as before.
CREATE FUNCTION legacy_organization() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'companies' THEN
      INSERT INTO agencies (id, name, slug)
        VALUES (legacy_later_organization(), 'SuperBaileys', 'workspaces-since-update')
        ON CONFLICT DO NOTHING;
      NEW.agency_id := legacy_later_organization();
    ELSIF TG_TABLE_NAME = 'ai_connections' THEN
      -- v0.1.0 finds a connection only through its organization, if there is just one
      SELECT min(id::text)::uuid INTO NEW.agency_id FROM agencies
        WHERE id <> legacy_later_organization() HAVING count(*) = 1;
    ELSE
      SELECT agency_id INTO NEW.agency_id FROM companies WHERE id = NEW.company_id;
    END IF;
    RETURN NEW;
  END $$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'agency_id' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND c.relname NOT IN ('agency_members', 'agency_ai_hidden')
  LOOP
    -- the name puts it before the other triggers of a table, which read the column
    EXECUTE format('CREATE TRIGGER "a_legacy_organization" BEFORE INSERT ON %I
      FOR EACH ROW WHEN (NEW.agency_id IS NULL) EXECUTE FUNCTION legacy_organization()', t);
  END LOOP;
END $$;
