-- 135-powered-by (AD-154): the branding of SuperBaileys itself, on until the super-admin turns it off.
ALTER TABLE "instance_settings" ADD COLUMN "powered_by" boolean DEFAULT true NOT NULL;