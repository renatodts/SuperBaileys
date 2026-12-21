CREATE TABLE "bot_webhook_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"webhook_id" uuid,
	"wa_number_id" uuid NOT NULL,
	"dedupe" text,
	"status" text NOT NULL,
	"reason" text,
	"input" jsonb,
	"conversation_id" uuid,
	"run_id" uuid,
	"new_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "bot_webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"wa_number_id" uuid NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"secret_hash" "bytea" NOT NULL,
	"sign_header" text,
	"sign_secret" "bytea",
	"phone_path" text NOT NULL,
	"name_path" text,
	"vars" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allow_new" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD COLUMN "trigger" text DEFAULT 'message' NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_webhook_calls" ADD CONSTRAINT "bot_webhook_calls_webhook_id_bot_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."bot_webhooks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_webhook_calls_webhook_idx" ON "bot_webhook_calls" USING btree ("webhook_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_webhook_calls_dedupe_idx" ON "bot_webhook_calls" USING btree ("webhook_id","dedupe");--> statement-breakpoint
CREATE INDEX "bot_webhook_calls_new_idx" ON "bot_webhook_calls" USING btree ("wa_number_id","new_at");--> statement-breakpoint
CREATE INDEX "bot_webhook_calls_company_idx" ON "bot_webhook_calls" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_webhook_calls_conversation_idx" ON "bot_webhook_calls" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_webhooks_agent_idx" ON "bot_webhooks" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "bot_webhooks_number_idx" ON "bot_webhooks" USING btree ("wa_number_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_webhooks_name_key" ON "bot_webhooks" USING btree ("agent_id",lower("name"));--> statement-breakpoint
-- Hand-written from here (51-http-integrations doors 3-5): tenant keys, isolation and the lookup.
ALTER TABLE "bot_webhooks" ADD CONSTRAINT "bot_webhooks_agent_tenant_fk"
  FOREIGN KEY ("agent_id", "agency_id", "company_id")
  REFERENCES "bot_agents" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "bot_webhooks" ADD CONSTRAINT "bot_webhooks_number_tenant_fk"
  FOREIGN KEY ("wa_number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "bot_webhooks" ADD CONSTRAINT "bot_webhooks_sign_check"
  CHECK (("sign_header" IS NULL) = ("sign_secret" IS NULL));
--> statement-breakpoint
ALTER TABLE "bot_webhook_calls" ADD CONSTRAINT "bot_webhook_calls_number_tenant_fk"
  FOREIGN KEY ("wa_number_id", "agency_id", "company_id")
  REFERENCES "wa_numbers" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "bot_webhook_calls" ADD CONSTRAINT "bot_webhook_calls_status_check"
  CHECK ("status" IN ('pending', 'started', 'skipped', 'refused', 'repeated'));
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD CONSTRAINT "bot_runs_trigger_check"
  CHECK ("trigger" IN ('message', 'webhook'));
--> statement-breakpoint
ALTER TABLE "bot_webhooks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bot_webhooks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "bot_webhooks_tenant" ON "bot_webhooks"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "bot_webhook_calls" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bot_webhook_calls" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "bot_webhook_calls_tenant" ON "bot_webhook_calls"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- The public receiver knows only the id of the address: this answers whose it is and the hash the
-- secret must match, and only for an active company of an active agency.
CREATE FUNCTION webhook_for_call(target uuid)
  RETURNS TABLE (agency_id uuid, company_id uuid, secret_hash bytea)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT w.agency_id, w.company_id, w.secret_hash
    FROM bot_webhooks w
    JOIN companies c ON c.id = w.company_id AND c.status = 'active'
    JOIN agencies a ON a.id = w.agency_id AND a.status = 'active'
    WHERE w.id = target
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION webhook_for_call(uuid) FROM PUBLIC;
