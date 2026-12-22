ALTER TYPE "public"."custom_field_type" ADD VALUE 'boolean';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'multiselect';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'email';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'url';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'money';--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "photo_key" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "photo_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "wa_id_asked" boolean DEFAULT false NOT NULL;