-- Agency domains from the panel (52-agency-domains doors 1 and 3, AD-067).
ALTER TABLE "agencies" ADD COLUMN "domain_setup" jsonb;--> statement-breakpoint
-- Whether the TLS edge may issue a certificate for a host: the live domain, or the claim that
-- already proved itself by DNS, of an active agency. It answers yes or no, nothing else.
CREATE FUNCTION tls_allowed_for_host(target_host text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$ SELECT EXISTS (
    SELECT 1 FROM agencies a
    WHERE a.status = 'active' AND (
      lower(a.domain) = lower(target_host)
      OR (a.domain_setup->'claim'->>'domain' = lower(target_host)
        AND a.domain_setup->'claim'->>'verifiedAt' IS NOT NULL)
    )
  ) $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION tls_allowed_for_host(text) FROM PUBLIC;
