-- Default agency and company (43-default-org door 1, AD-059).
ALTER TABLE "agencies" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agencies_default_key" ON "agencies" USING btree ((true)) WHERE "agencies"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "companies_default_key" ON "companies" USING btree ("agency_id") WHERE "companies"."is_default";--> statement-breakpoint
-- 43-default-org criterion 6: existing installs get no new rows; only the sole agency, and inside
-- it the sole company (any status), are marked as the defaults.
UPDATE "agencies" SET "is_default" = true WHERE (SELECT count(*) FROM "agencies") = 1;--> statement-breakpoint
UPDATE "companies" c SET "is_default" = true
WHERE (SELECT count(*) FROM "agencies") = 1
  AND (SELECT count(*) FROM "companies" o WHERE o."agency_id" = c."agency_id") = 1;
