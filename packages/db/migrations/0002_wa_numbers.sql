CREATE TYPE "public"."wa_desired_state" AS ENUM('running', 'stopped', 'logout');--> statement-breakpoint
CREATE TYPE "public"."wa_number_status" AS ENUM('idle', 'qr', 'pairing_code', 'connecting', 'connected', 'reconnecting', 'disconnected', 'logged_out', 'forbidden', 'qr_expired');--> statement-breakpoint
CREATE TABLE "wa_auth_keys" (
	"number_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"type" text NOT NULL,
	"key_id" text NOT NULL,
	"value" "bytea" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_auth_keys_number_id_type_key_id_pk" PRIMARY KEY("number_id","type","key_id")
);
--> statement-breakpoint
CREATE TABLE "wa_numbers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"label" text NOT NULL,
	"phone" text,
	"desired_state" "wa_desired_state" DEFAULT 'stopped' NOT NULL,
	"desired_version" integer DEFAULT 0 NOT NULL,
	"status" "wa_number_status" DEFAULT 'idle' NOT NULL,
	"status_reason" text,
	"session_token" text,
	"owner_gateway" text,
	"last_status_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD CONSTRAINT "wa_numbers_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD CONSTRAINT "wa_numbers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wa_numbers_company_idx" ON "wa_numbers" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wa_numbers_id_tenant_key" ON "wa_numbers" USING btree ("id","agency_id","company_id");