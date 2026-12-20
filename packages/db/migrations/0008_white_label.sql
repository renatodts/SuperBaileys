ALTER TABLE "agencies" ADD COLUMN "domain" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agencies_domain_key" ON "agencies" USING btree (lower("domain"));--> statement-breakpoint
-- White-label (06, door 3): the only reads of `agencies` a public route makes. Each returns the
-- agency id and its brand JSON, nothing else (no status, limits or other domains).
CREATE FUNCTION branding_for_host(target_host text)
  RETURNS TABLE (agency_id uuid, branding jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$ SELECT a.id, a.branding FROM agencies a WHERE lower(a.domain) = lower(target_host) $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION branding_for_host(text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION branding_for_agency(target uuid)
  RETURNS TABLE (agency_id uuid, branding jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$ SELECT a.id, a.branding FROM agencies a WHERE a.id = target $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION branding_for_agency(uuid) FROM PUBLIC;
