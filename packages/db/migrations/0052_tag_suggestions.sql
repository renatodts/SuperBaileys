CREATE TABLE "tag_merge_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"tag_a" uuid NOT NULL,
	"tag_b" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"dismissed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_suggestion_contacts" (
	"suggestion_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tag_suggestion_contacts_suggestion_id_contact_id_pk" PRIMARY KEY("suggestion_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "tag_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"dismissed_at" timestamp with time zone,
	"tag_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tag_merge_suggestions_pair_key" ON "tag_merge_suggestions" USING btree ("tag_a","tag_b");--> statement-breakpoint
CREATE INDEX "tag_merge_suggestions_b_idx" ON "tag_merge_suggestions" USING btree ("tag_b");--> statement-breakpoint
CREATE INDEX "tag_merge_suggestions_company_idx" ON "tag_merge_suggestions" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "tag_suggestion_contacts_contact_idx" ON "tag_suggestion_contacts" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tag_suggestions_company_key" ON "tag_suggestions" USING btree ("company_id","name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tag_suggestions_id_tenant_key" ON "tag_suggestions" USING btree ("id","agency_id","company_id");--> statement-breakpoint
CREATE INDEX "tag_suggestions_tag_idx" ON "tag_suggestions" USING btree ("tag_id");
--> statement-breakpoint
-- Hand-written from here (64-tag-suggestions doors 1, 2): tenant keys, checks and isolation.
ALTER TABLE "tag_suggestions" ADD CONSTRAINT "tag_suggestions_company_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ADD CONSTRAINT "tag_merge_suggestions_company_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_suggestions" ADD CONSTRAINT "tag_suggestions_tag_fk"
  FOREIGN KEY ("tag_id", "agency_id", "company_id")
  REFERENCES "tags" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_suggestion_contacts" ADD CONSTRAINT "tag_suggestion_contacts_suggestion_fk"
  FOREIGN KEY ("suggestion_id", "agency_id", "company_id")
  REFERENCES "tag_suggestions" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_suggestion_contacts" ADD CONSTRAINT "tag_suggestion_contacts_contact_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ADD CONSTRAINT "tag_merge_suggestions_a_fk"
  FOREIGN KEY ("tag_a", "agency_id", "company_id")
  REFERENCES "tags" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ADD CONSTRAINT "tag_merge_suggestions_b_fk"
  FOREIGN KEY ("tag_b", "agency_id", "company_id")
  REFERENCES "tags" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tag_suggestions" ADD CONSTRAINT "tag_suggestions_status"
  CHECK ("status" IN ('open', 'applied', 'dismissed') AND ("status" = 'applied') = ("tag_id" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ADD CONSTRAINT "tag_merge_suggestions_values"
  CHECK ("status" IN ('open', 'dismissed') AND "reason" IN ('spelling', 'words') AND "tag_a" < "tag_b");
--> statement-breakpoint
ALTER TABLE "tag_suggestions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tag_suggestions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tag_suggestions_tenant" ON "tag_suggestions"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "tag_suggestion_contacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tag_suggestion_contacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tag_suggestion_contacts_tenant" ON "tag_suggestion_contacts"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tag_merge_suggestions_tenant" ON "tag_merge_suggestions"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- The daily job has no tenant until it knows which companies have tags to compare: ids only, and
-- only of active companies of active agencies.
CREATE FUNCTION companies_with_tags()
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT c.agency_id, c.id
    FROM companies c
    JOIN agencies a ON a.id = c.agency_id AND a.status = 'active'
    WHERE c.status = 'active' AND (SELECT count(*) FROM tags t WHERE t.company_id = c.id) > 1
    ORDER BY c.id
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION companies_with_tags() FROM PUBLIC;
