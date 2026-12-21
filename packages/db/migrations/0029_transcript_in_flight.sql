-- 27-audio-transcription review finding 3: the budget check counts a company's audios whose
-- provider call is in flight; only pending transcripts are scanned.
CREATE INDEX IF NOT EXISTS "messages_transcript_pending_idx" ON "messages" ("company_id") WHERE ("payload"->'transcript'->>'status') = 'pending';
