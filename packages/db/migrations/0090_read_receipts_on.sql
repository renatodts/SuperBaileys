ALTER TABLE "users" ALTER COLUMN "mark_read_on_whatsapp" SET DEFAULT true;--> statement-breakpoint
-- Off could not be told from never chosen, and off was the start: on for everybody, once (AD-027).
UPDATE "users" SET "mark_read_on_whatsapp" = true WHERE NOT "mark_read_on_whatsapp";
