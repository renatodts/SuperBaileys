ALTER TABLE "companies" ADD COLUMN "retention_months" integer;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "retention_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "retention_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "ai_off" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Hand-written from here (93-privacy S6): the times a company may choose, and the worker's list, ids only.
ALTER TABLE "companies" ADD CONSTRAINT "companies_retention" CHECK (
  ("retention_months" IS NULL OR "retention_months" IN (3, 6, 12, 24, 36, 60))
  AND ("retention_months" IS NULL) = ("retention_from" IS NULL)
);
--> statement-breakpoint
CREATE FUNCTION companies_with_retention_due()
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT c.agency_id, c.id FROM companies c
    WHERE c.retention_months IS NOT NULL AND c.retention_from <= clock_timestamp()
      AND (c.retention_done_at IS NULL OR c.retention_done_at < clock_timestamp() - interval '24 hours')
    ORDER BY c.retention_done_at NULLS FIRST
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION companies_with_retention_due() FROM PUBLIC;
