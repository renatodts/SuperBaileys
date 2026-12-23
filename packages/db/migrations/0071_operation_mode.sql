CREATE TABLE "instance_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"mode" text DEFAULT 'agencies' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The installation's own settings (91-operation-mode, AD-111): one row, no tenant; the runtime role
-- only reads them (roles.ts). Installations that exist keep every screen.
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_singleton" CHECK ("id" = 1);--> statement-breakpoint
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_mode" CHECK ("mode" IN ('individual', 'business', 'agencies'));--> statement-breakpoint
INSERT INTO "instance_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
