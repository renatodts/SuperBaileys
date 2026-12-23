ALTER TABLE "stores" ADD COLUMN "sending_paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- A store connected before sends only after an admin says so: its silence may have been a choice.
UPDATE "stores" SET "sending_paused" = true WHERE NOT "sending";
