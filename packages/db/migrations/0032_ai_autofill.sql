-- 34-ai-extra-tools (AD-051): auto-fill switches per company (on by default) and per contact (door 3).
ALTER TABLE "companies" ADD COLUMN "ai_autofill" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "ai_autofill_off" boolean DEFAULT false NOT NULL;