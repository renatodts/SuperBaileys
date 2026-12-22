CREATE TABLE "queue_members" (
	"queue_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"last_assigned_at" timestamp with time zone,
	CONSTRAINT "queue_members_queue_id_user_id_pk" PRIMARY KEY("queue_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "queues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"auto_assign" boolean DEFAULT false NOT NULL,
	"max_open" integer DEFAULT 20 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "queue_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "queue_skip_user_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "auto_assigned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "auto_assigned_hold" boolean;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "queue_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "receiving" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD COLUMN "queue_id" uuid;--> statement-breakpoint
ALTER TABLE "queue_members" ADD CONSTRAINT "queue_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "queue_members_user_idx" ON "queue_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "queues_name_key" ON "queues" USING btree ("company_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "queues_id_tenant_key" ON "queues" USING btree ("id","agency_id","company_id");--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_queue_skip_user_id_users_id_fk" FOREIGN KEY ("queue_skip_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversations_queue_idx" ON "conversations" USING btree ("queue_id","status","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_auto_assigned_idx" ON "conversations" USING btree ("company_id","auto_assigned_at") WHERE "conversations"."auto_assigned_at" is not null;--> statement-breakpoint
-- Hand-written from here (58-inbox-queues door 1): tenant keys, sizes and isolation. A deleted
-- queue leaves its numbers and conversations with no queue.
ALTER TABLE "queues" ADD CONSTRAINT "queues_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "queues" ADD CONSTRAINT "queues_sizes"
  CHECK (length("name") BETWEEN 1 AND 60 AND "max_open" BETWEEN 1 AND 200);
--> statement-breakpoint
ALTER TABLE "queue_members" ADD CONSTRAINT "queue_members_queue_fk"
  FOREIGN KEY ("queue_id", "agency_id", "company_id")
  REFERENCES "queues" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "wa_numbers" ADD CONSTRAINT "wa_numbers_queue_fk"
  FOREIGN KEY ("queue_id", "agency_id", "company_id")
  REFERENCES "queues" ("id", "agency_id", "company_id") ON DELETE SET NULL ("queue_id");
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_queue_fk"
  FOREIGN KEY ("queue_id", "agency_id", "company_id")
  REFERENCES "queues" ("id", "agency_id", "company_id") ON DELETE SET NULL ("queue_id");
--> statement-breakpoint
ALTER TABLE "queues" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "queues" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "queues_tenant" ON "queues"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "queue_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "queue_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "queue_members_tenant" ON "queue_members"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
-- Door 2: the round-robin sweep has no tenant until it knows which companies have work. Ids only,
-- and only of active companies of active agencies (criterion 19).
CREATE FUNCTION queues_to_distribute()
  RETURNS TABLE (agency_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT c.agency_id, c.id
    FROM companies c
    JOIN agencies a ON a.id = c.agency_id AND a.status = 'active'
    WHERE c.status = 'active' AND (
      EXISTS (
        SELECT 1 FROM queues q
        JOIN conversations v ON v.queue_id = q.id AND v.status = 'waiting'
        WHERE q.company_id = c.id AND q.auto_assign
      )
      OR EXISTS (
        SELECT 1 FROM conversations v
        WHERE v.company_id = c.id AND v.auto_assigned_at IS NOT NULL
      )
    )
    ORDER BY c.id
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION queues_to_distribute() FROM PUBLIC;
