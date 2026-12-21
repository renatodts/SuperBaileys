ALTER TABLE "bot_runs" ADD COLUMN "participant" text;--> statement-breakpoint
ALTER TABLE "wa_groups" ADD COLUMN "bot_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "wa_groups" ADD COLUMN "bot_keywords" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_groups" ADD COLUMN "bot_participant_mode" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_groups" ADD COLUMN "bot_participants" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_groups" ADD COLUMN "bot_since" timestamp with time zone;