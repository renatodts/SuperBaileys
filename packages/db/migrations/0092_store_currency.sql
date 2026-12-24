ALTER TABLE "stores" ADD COLUMN "currency" text DEFAULT 'BRL' NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "currency_since" timestamp with time zone;