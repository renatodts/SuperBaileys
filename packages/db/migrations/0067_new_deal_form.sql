ALTER TABLE "deal_fields" ADD COLUMN "show_on_create" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "request_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "deals_company_request_key" ON "deals" USING btree ("company_id","request_id");