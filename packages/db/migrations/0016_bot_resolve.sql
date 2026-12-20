ALTER TABLE "conversations" ADD COLUMN "bot_off" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "bot_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "bot_on_resolve" text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_bot_on_resolve_check" CHECK ("users"."bot_on_resolve" in ('ask', 'on', 'off'));
