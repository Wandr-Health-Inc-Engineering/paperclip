CREATE TABLE "tethr_store_mirror" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tethr_turn_slack_targets" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"target" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tethr_turn_slack_targets" ADD CONSTRAINT "tethr_turn_slack_targets_run_id_tethr_route_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tethr_route_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tethr_turn_slack_targets" ADD CONSTRAINT "tethr_turn_slack_targets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
