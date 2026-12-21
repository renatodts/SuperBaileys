CREATE TABLE "bot_builder_applies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid,
	"summary" text DEFAULT '' NOT NULL,
	"items" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "bot_builder_applies" ADD CONSTRAINT "bot_builder_applies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_builder_applies_company_idx" ON "bot_builder_applies" USING btree ("company_id","created_at");--> statement-breakpoint
-- Hand-written from here (50-bot-builder doors 1 and 4): tenant isolation (AD-003) and the usage source.
ALTER TABLE "bot_builder_applies" ADD CONSTRAINT "bot_builder_applies_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "bot_builder_applies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bot_builder_applies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "bot_builder_applies_tenant" ON "bot_builder_applies"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_source_check";
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check"
  CHECK ("source" IN ('test', 'bot', 'transcribe', 'builder'));
