ALTER TABLE "tethr_notifications" ADD COLUMN "recipient_member_id" uuid;--> statement-breakpoint
ALTER TABLE "tethr_notifications" ADD COLUMN "for_admins" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE "tethr_notification_reads" (
	"notification_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tethr_notification_reads_notification_id_member_id_pk" PRIMARY KEY("notification_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "tethr_notification_reads" ADD CONSTRAINT "tethr_notification_reads_notification_id_tethr_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."tethr_notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tethr_notification_reads_member_idx" ON "tethr_notification_reads" USING btree ("member_id");--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "member_id" uuid;
