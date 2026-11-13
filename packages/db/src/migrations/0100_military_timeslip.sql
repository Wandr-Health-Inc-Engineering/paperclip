CREATE TABLE "tethr_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor" text NOT NULL,
	"kind" text NOT NULL,
	"subject" text,
	"from_value" text,
	"to_value" text,
	"summary" text NOT NULL,
	"how" text NOT NULL,
	"approved_by" text,
	"thread_id" text,
	"run_id" text,
	"connector" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tethr_changes" ADD CONSTRAINT "tethr_changes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tethr_changes_company_at_idx" ON "tethr_changes" USING btree ("company_id","at");--> statement-breakpoint
CREATE INDEX "tethr_changes_company_run_idx" ON "tethr_changes" USING btree ("company_id","run_id");