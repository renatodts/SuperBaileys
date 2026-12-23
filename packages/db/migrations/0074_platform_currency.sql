ALTER TABLE "instance_settings" ADD COLUMN "currency" text DEFAULT 'BRL' NOT NULL;--> statement-breakpoint
-- The currency of the installation (103-platform-currency, AD-121): only ones with two decimals, since
-- every stored amount is in hundredths. Installations that exist stay in reais.
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_currency" CHECK ("currency" IN ('BRL', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'MXN', 'ARS', 'COP', 'PEN', 'UYU'));
