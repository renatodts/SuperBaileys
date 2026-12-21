CREATE TABLE "http_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"host" text NOT NULL,
	"header_name" text,
	"secret" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "http_credentials_name_key" ON "http_credentials" USING btree ("company_id",lower("name"));--> statement-breakpoint
-- Hand-written from here (51-http-integrations door 1): tenant isolation (AD-003) and the kinds.
ALTER TABLE "http_credentials" ADD CONSTRAINT "http_credentials_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "http_credentials" ADD CONSTRAINT "http_credentials_kind_check"
  CHECK ("kind" IN ('header', 'bearer', 'basic') AND ("kind" = 'header') = ("header_name" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "http_credentials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "http_credentials" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "http_credentials_tenant" ON "http_credentials"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
