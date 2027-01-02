CREATE TABLE "cron_audit_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cron_audit_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"samples" integer NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'RUNNING' NOT NULL,
	"representative_run_id" uuid,
	"lighthouse_version" text,
	"chrome_version" text,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "cron_audit_metrics" (
	"check_id" uuid NOT NULL,
	"step_index" integer NOT NULL,
	"step_name" text NOT NULL,
	"step_type" text NOT NULL,
	"metric" text NOT NULL,
	"median" double precision NOT NULL,
	"min" double precision NOT NULL,
	"max" double precision NOT NULL,
	"sample_count" integer NOT NULL,
	CONSTRAINT "cron_audit_metrics_check_id_step_index_metric_pk" PRIMARY KEY("check_id","step_index","metric")
);
--> statement-breakpoint
CREATE TABLE "cron_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" text NOT NULL,
	"template_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"source" text DEFAULT 'portal' NOT NULL,
	"client_id" text,
	"client_name" text,
	"interval_hours" integer NOT NULL,
	"samples" integer NOT NULL,
	"pause_after_failures" integer NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"pause_reason" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"next_due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "audit_runs" ADD COLUMN "cron_check_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_runs" ADD COLUMN "sample_number" integer;--> statement-breakpoint
ALTER TABLE "cron_audit_checks" ADD CONSTRAINT "cron_audit_checks_cron_audit_id_cron_audits_id_fk" FOREIGN KEY ("cron_audit_id") REFERENCES "public"."cron_audits"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "cron_audit_checks" ADD CONSTRAINT "cron_audit_checks_template_id_audit_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."audit_templates"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "cron_audit_metrics" ADD CONSTRAINT "cron_audit_metrics_check_id_cron_audit_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."cron_audit_checks"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "cron_audits" ADD CONSTRAINT "cron_audits_template_id_audit_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."audit_templates"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "cron_audit_checks_due_key" ON "cron_audit_checks" USING btree ("cron_audit_id","due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cron_audit_checks_running_key" ON "cron_audit_checks" USING btree ("cron_audit_id") WHERE "cron_audit_checks"."status" = 'RUNNING';--> statement-breakpoint
CREATE INDEX "cron_audits_due_idx" ON "cron_audits" USING btree ("status","next_due_at");--> statement-breakpoint
CREATE INDEX "cron_audits_project_idx" ON "cron_audits" USING btree ("project_id","created_at","id");--> statement-breakpoint
ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_cron_check_id_cron_audit_checks_id_fk" FOREIGN KEY ("cron_check_id") REFERENCES "public"."cron_audit_checks"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_runs_cron_sample_key" ON "audit_runs" USING btree ("cron_check_id","sample_number");