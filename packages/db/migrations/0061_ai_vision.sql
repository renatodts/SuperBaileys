ALTER TABLE "ai_agents" ADD COLUMN "read_images" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "image_models" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "known_image_models" text[] DEFAULT '{}'::text[] NOT NULL;