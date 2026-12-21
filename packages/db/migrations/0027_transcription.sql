CREATE TABLE "ai_transcription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"connection_id" uuid NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "monthly_audio_minutes_per_company" integer DEFAULT 300 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "audio_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_transcription_company_key" ON "ai_transcription" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "ai_transcription_connection_idx" ON "ai_transcription" USING btree ("connection_id");