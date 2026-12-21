-- Knowledge base of AI agents (36-knowledge-base door 1, AD-053): tenant isolation (AD-003),
-- composite tenant FKs so a chunk names only a document of its own company, and size CHECKs
-- (criteria 2, 4). Hand-written: drizzle-kit does not emit these.

ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_company_agency_fk"
  FOREIGN KEY ("company_id", "agency_id") REFERENCES "companies" ("id", "agency_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_sizes"
  CHECK (char_length("title") BETWEEN 1 AND 120 AND char_length("content") BETWEEN 1 AND 200000
    AND "chars" = char_length("content") AND "chunks" >= 1
    AND ("file_name" IS NULL OR char_length("file_name") BETWEEN 1 AND 255)
    AND ("url" IS NULL OR char_length("url") BETWEEN 1 AND 2000));
--> statement-breakpoint
ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_source"
  CHECK ("source" IN ('text', 'pdf', 'page')
    AND ("source" <> 'page' OR "url" IS NOT NULL)
    AND ("source" <> 'pdf' OR "file_name" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD CONSTRAINT "kb_chunks_document_tenant_fk"
  FOREIGN KEY ("document_id", "agency_id", "company_id")
  REFERENCES "kb_documents" ("id", "agency_id", "company_id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD CONSTRAINT "kb_chunks_sizes"
  CHECK (char_length("text") BETWEEN 1 AND 1500 AND "position" >= 0);
--> statement-breakpoint
ALTER TABLE "kb_documents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "kb_documents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "kb_documents_tenant" ON "kb_documents"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
--> statement-breakpoint
ALTER TABLE "kb_chunks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "kb_chunks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "kb_chunks_tenant" ON "kb_chunks"
  USING ("agency_id" = app_current_agency() AND app_company_visible("company_id"))
  WITH CHECK ("agency_id" = app_current_agency() AND app_company_visible("company_id"));
