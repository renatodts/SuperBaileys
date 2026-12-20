CREATE TYPE "public"."bot_agent_kind" AS ENUM('flow');--> statement-breakpoint
CREATE TYPE "public"."bot_entry_mode" AS ENUM('always', 'off_hours', 'after_minutes');--> statement-breakpoint
CREATE TABLE "bot_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "bot_agent_kind" DEFAULT 'flow' NOT NULL,
	"flow" jsonb NOT NULL,
	"flow_version" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"entry_mode" "bot_entry_mode" DEFAULT 'always' NOT NULL,
	"entry_minutes" integer,
	"timezone" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"hours" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"max_messages" integer DEFAULT 20 NOT NULL,
	"handoff_keywords" text[] DEFAULT '{atendente,humano,pessoa}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"agent_id" uuid,
	"agent_name" text NOT NULL,
	"flow_version" integer NOT NULL,
	"state" jsonb NOT NULL,
	"messages_sent" integer DEFAULT 0 NOT NULL,
	"turn" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "bot_disabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "bot_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "bot_turn_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "bot_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "bot_linked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "bot_agents_company_idx" ON "bot_agents" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_agents_id_tenant_key" ON "bot_agents" USING btree ("id","agency_id","company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_runs_active_key" ON "bot_runs" USING btree ("conversation_id") WHERE "bot_runs"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "bot_runs_conversation_idx" ON "bot_runs" USING btree ("conversation_id","started_at");