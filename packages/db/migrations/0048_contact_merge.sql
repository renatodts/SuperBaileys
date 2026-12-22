CREATE TABLE "contact_distinct" (
	"contact_a" uuid NOT NULL,
	"contact_b" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_distinct_contact_a_contact_b_pk" PRIMARY KEY("contact_a","contact_b")
);
--> statement-breakpoint
CREATE TABLE "contact_wa_ids" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"wa_id" text NOT NULL,
	"seen" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "merged_records" (
	"old_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"new_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_distinct" ADD CONSTRAINT "contact_distinct_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_distinct_b_idx" ON "contact_distinct" USING btree ("contact_b");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_wa_ids_company_wa_id_key" ON "contact_wa_ids" USING btree ("company_id","wa_id");--> statement-breakpoint
CREATE INDEX "contact_wa_ids_contact_idx" ON "contact_wa_ids" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "merged_records_new_idx" ON "merged_records" USING btree ("new_id");--> statement-breakpoint
-- Hand-written from here (59-contact-merge doors 1-3): tenant keys, checks and isolation.
ALTER TABLE "contact_wa_ids" ADD CONSTRAINT "contact_wa_ids_contact_tenant_fk"
  FOREIGN KEY ("contact_id", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "merged_records" ADD CONSTRAINT "merged_records_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "merged_records" ADD CONSTRAINT "merged_records_kind"
  CHECK ("kind" IN ('contact', 'conversation'));
--> statement-breakpoint
ALTER TABLE "contact_distinct" ADD CONSTRAINT "contact_distinct_a_fk"
  FOREIGN KEY ("contact_a", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "contact_distinct" ADD CONSTRAINT "contact_distinct_b_fk"
  FOREIGN KEY ("contact_b", "agency_id", "company_id")
  REFERENCES "contacts" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "contact_distinct" ADD CONSTRAINT "contact_distinct_order"
  CHECK ("contact_a" < "contact_b");
--> statement-breakpoint
ALTER TABLE "contact_wa_ids" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_wa_ids" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "contact_wa_ids_tenant" ON "contact_wa_ids"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "merged_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "merged_records" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "merged_records_tenant" ON "merged_records"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "contact_distinct" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_distinct" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "contact_distinct_tenant" ON "contact_distinct"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
