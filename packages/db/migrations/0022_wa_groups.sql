CREATE TYPE "public"."group_admin" AS ENUM('member', 'admin', 'superadmin');--> statement-breakpoint
CREATE TABLE "wa_group_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"jid" text NOT NULL,
	"alt_jid" text,
	"name" text,
	"admin" "group_admin" DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wa_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"wa_number_id" uuid NOT NULL,
	"jid" text NOT NULL,
	"subject" text,
	"description" text,
	"announce" boolean DEFAULT false NOT NULL,
	"restrict_info" boolean DEFAULT false NOT NULL,
	"self_admin" boolean DEFAULT false NOT NULL,
	"size" integer,
	"left_at" timestamp with time zone,
	"self_state_at" timestamp with time zone,
	"metadata_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "group_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "wa_group_participants_group_jid_key" ON "wa_group_participants" USING btree ("group_id","jid");--> statement-breakpoint
CREATE UNIQUE INDEX "wa_groups_number_jid_key" ON "wa_groups" USING btree ("wa_number_id","jid");--> statement-breakpoint
CREATE UNIQUE INDEX "wa_groups_id_tenant_key" ON "wa_groups" USING btree ("id","agency_id","company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_number_group_key" ON "conversations" USING btree ("wa_number_id","group_id");