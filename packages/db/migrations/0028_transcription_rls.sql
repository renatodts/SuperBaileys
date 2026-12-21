-- Audio transcription (27-audio-transcription doors 1 and 3, AD-046): tenant isolation (AD-003)
-- and composite tenant FKs, so a company's setting names only its own company and a connection
-- of its own agency; usage rows may now be `transcribe`. Hand-written: drizzle-kit does not emit these.

ALTER TABLE "ai_transcription" ADD CONSTRAINT "ai_transcription_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "ai_transcription" ADD CONSTRAINT "ai_transcription_connection_agency_fk"
  FOREIGN KEY ("connection_id", "agency_id") REFERENCES "ai_connections" ("id", "agency_id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_transcription" ADD CONSTRAINT "ai_transcription_model_size"
  CHECK (char_length("model") BETWEEN 1 AND 200);
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_audio_budget_range"
  CHECK ("monthly_audio_minutes_per_company" BETWEEN 0 AND 100000);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_audio_seconds_range"
  CHECK ("audio_seconds" >= 0);
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_source_check";
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check"
  CHECK ("source" IN ('test', 'bot', 'transcribe'));
--> statement-breakpoint
ALTER TABLE "ai_transcription" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_transcription" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_transcription_tenant" ON "ai_transcription"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
