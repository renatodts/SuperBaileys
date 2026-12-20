CREATE TABLE "ai_agent_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"skill_id" uuid,
	"global_skill_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_global_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"when" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"disabled_tools" text[] DEFAULT '{}'::text[] NOT NULL,
	"search_provider" text,
	"search_url" text,
	"search_key" "bytea",
	"search_key_hint" text,
	"search_daily_per_company" integer DEFAULT 20 NOT NULL,
	"search_monthly_instance" integer DEFAULT 1000 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"when" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_agents" ADD COLUMN "tools" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_agents" ADD COLUMN "crm" jsonb DEFAULT '{"fields":[],"tags":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "created_by_run_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_agent_skills" ADD CONSTRAINT "ai_agent_skills_global_skill_id_ai_global_skills_id_fk" FOREIGN KEY ("global_skill_id") REFERENCES "public"."ai_global_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_skills_skill_key" ON "ai_agent_skills" USING btree ("agent_id","skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_skills_global_key" ON "ai_agent_skills" USING btree ("agent_id","global_skill_id");--> statement-breakpoint
CREATE INDEX "ai_agent_skills_skill_idx" ON "ai_agent_skills" USING btree ("skill_id");--> statement-breakpoint
CREATE INDEX "ai_agent_skills_global_idx" ON "ai_agent_skills" USING btree ("global_skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_global_skills_name_key" ON "ai_global_skills" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_skills_name_key" ON "ai_skills" USING btree ("company_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_skills_id_tenant_key" ON "ai_skills" USING btree ("id","agency_id","company_id");--> statement-breakpoint
CREATE INDEX "deals_created_by_run_idx" ON "deals" USING btree ("created_by_run_id");