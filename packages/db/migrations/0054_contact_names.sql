CREATE TABLE "wa_contact_names" (
	"number_id" uuid NOT NULL,
	"wa_id" text NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"alt_id" text,
	"saved_name" text,
	"push_name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_contact_names_number_id_wa_id_pk" PRIMARY KEY("number_id","wa_id")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "saved_name" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "push_name" text;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "contacts_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "names_forgotten_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "wa_contact_names_company_wa_id_idx" ON "wa_contact_names" USING btree ("company_id","wa_id");--> statement-breakpoint
CREATE INDEX "wa_contact_names_company_alt_id_idx" ON "wa_contact_names" USING btree ("company_id","alt_id");--> statement-breakpoint
-- Hand-written from here (68-contact-names door 1): tenant keys and isolation.
ALTER TABLE "wa_contact_names" ADD CONSTRAINT "wa_contact_names_number_tenant_fk"
  FOREIGN KEY ("number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "wa_contact_names" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wa_contact_names" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "wa_contact_names_tenant" ON "wa_contact_names"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
