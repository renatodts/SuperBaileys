CREATE TABLE "store_panel_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"person_id" text NOT NULL,
	"name" text,
	"email" text,
	"active" boolean,
	"user_id" uuid,
	"nobody" boolean DEFAULT false NOT NULL,
	"seen_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "store_panel_users" ADD CONSTRAINT "store_panel_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_panel_users_person_key" ON "store_panel_users" USING btree ("store_id","person_id");--> statement-breakpoint
-- Hand-written from here (122-store-people, AD-143): workspace isolation (AD-003).
CREATE UNIQUE INDEX "stores_id_workspace_key" ON "stores" USING btree ("id", "workspace_id");
--> statement-breakpoint
ALTER TABLE "store_panel_users" ADD CONSTRAINT "store_panel_users_store_fk"
  FOREIGN KEY ("store_id", "workspace_id") REFERENCES "stores" ("id", "workspace_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "store_panel_users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_panel_users" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "store_panel_users_workspace" ON "store_panel_users"
  USING (app_workspace_visible("workspace_id")) WITH CHECK (app_workspace_visible("workspace_id"));
