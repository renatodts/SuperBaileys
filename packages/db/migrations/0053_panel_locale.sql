-- 65-i18n-web door 1 (AD-084): the panel's language of each person. Null follows the browser.
-- People who already have an account read the panel in Portuguese today, so they keep it until they
-- pick something else (criterion 2a).
ALTER TABLE "users" ADD COLUMN "locale" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_locale_check" CHECK ("locale" IN ('en', 'pt-BR'));--> statement-breakpoint
UPDATE "users" SET "locale" = 'pt-BR';
