ALTER TABLE "messages" ADD COLUMN "wa_read_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mark_read_on_whatsapp" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "messages_read_pending_idx" ON "messages" USING btree ("conversation_id") WHERE "messages"."direction" = 'in' and "messages"."wa_read_sent_at" is null;