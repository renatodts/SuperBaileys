-- Shared inbox: company-scoped tenant isolation (AD-003, AD-018) and the request-time access
-- lookup. Hand-written: drizzle-kit does not emit composite FKs to non-pk keys, FORCE RLS or functions.

ALTER TABLE "contacts" ADD CONSTRAINT "contacts_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_number_tenant_fk"
  FOREIGN KEY ("wa_number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_contact_tenant_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_tenant_fk"
  FOREIGN KEY ("conversation_id", "agency_id", "company_id")
  REFERENCES "conversations" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_number_tenant_fk"
  FOREIGN KEY ("wa_number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "contacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "contacts_tenant" ON "contacts"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "conversations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "conversations_tenant" ON "conversations"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "messages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "messages_tenant" ON "messages"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- Request-time access (AD-018): the given user's memberships in active agencies and companies.
-- One row per company membership, plus one `master` row (company_id null) per agency mastered.
-- SECURITY DEFINER: runs as the migration owner, which row level security does not filter.
CREATE FUNCTION user_access(target uuid)
  RETURNS TABLE (agency_id uuid, agency_name text, company_id uuid, company_name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.id, a.name, NULL::uuid, NULL::text, 'master'
    FROM agency_members am JOIN agencies a ON a.id = am.agency_id
    WHERE am.user_id = target AND a.status = 'active'
    UNION ALL
    SELECT a.id, a.name, c.id, c.name, cm.role::text
    FROM company_members cm
    JOIN companies c ON c.id = cm.company_id
    JOIN agencies a ON a.id = cm.agency_id
    WHERE cm.user_id = target AND a.status = 'active' AND c.status = 'active'
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION user_access(uuid) FROM PUBLIC;
