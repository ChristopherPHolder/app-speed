ALTER TABLE "user_flow_audit_results" ALTER COLUMN "flow_result_record_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "user_flow_audit_results" ALTER COLUMN "report_html_record_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "user_flow_audit_results" ADD COLUMN "results" jsonb;