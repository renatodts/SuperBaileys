CREATE TABLE "ai_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"temperature" numeric(3, 2),
	"max_tokens" integer DEFAULT 2000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"name" text NOT NULL,
	"preset" text NOT NULL,
	"base_url" text NOT NULL,
	"api_key" "bytea",
	"key_hint" text,
	"default_model" text,
	"monthly_tokens_per_company" bigint DEFAULT 2000000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"agent_id" uuid,
	"connection_id" uuid,
	"source" text NOT NULL,
	"model" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agents_name_key" ON "ai_agents" USING btree ("company_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agents_id_tenant_key" ON "ai_agents" USING btree ("id","agency_id","company_id");--> statement-breakpoint
CREATE INDEX "ai_agents_connection_idx" ON "ai_agents" USING btree ("connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_name_key" ON "ai_connections" USING btree ("agency_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_id_agency_key" ON "ai_connections" USING btree ("id","agency_id");--> statement-breakpoint
CREATE INDEX "ai_usage_budget_idx" ON "ai_usage" USING btree ("company_id","connection_id","created_at");