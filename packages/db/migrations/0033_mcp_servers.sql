CREATE TABLE "agency_ai_hidden" (
	"agency_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_ai_hidden_agency_id_kind_ref_pk" PRIMARY KEY("agency_id","kind","ref")
);
--> statement-breakpoint
CREATE TABLE "ai_agent_mcp_tools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"server_id" uuid,
	"global_server_id" uuid,
	"tool" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_global_mcp_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"headers" "bytea",
	"header_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"header_hints" text[] DEFAULT '{}'::text[] NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools_at" timestamp with time zone,
	"status" text,
	"status_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"daily_per_company" integer DEFAULT 200 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"headers" "bytea",
	"header_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"header_hints" text[] DEFAULT '{}'::text[] NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools_at" timestamp with time zone,
	"status" text,
	"status_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agency_ai_hidden" ADD CONSTRAINT "agency_ai_hidden_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_mcp_tools" ADD CONSTRAINT "ai_agent_mcp_tools_global_server_id_ai_global_mcp_servers_id_fk" FOREIGN KEY ("global_server_id") REFERENCES "public"."ai_global_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_mcp_tools_server_key" ON "ai_agent_mcp_tools" USING btree ("agent_id","server_id","tool");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_mcp_tools_global_key" ON "ai_agent_mcp_tools" USING btree ("agent_id","global_server_id","tool");--> statement-breakpoint
CREATE INDEX "ai_agent_mcp_tools_server_idx" ON "ai_agent_mcp_tools" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX "ai_agent_mcp_tools_global_idx" ON "ai_agent_mcp_tools" USING btree ("global_server_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_global_mcp_servers_name_key" ON "ai_global_mcp_servers" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_servers_name_key" ON "mcp_servers" USING btree ("company_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_servers_id_tenant_key" ON "mcp_servers" USING btree ("id","agency_id","company_id");