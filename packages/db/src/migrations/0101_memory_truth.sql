ALTER TABLE "tethr_memory_notes" ADD COLUMN "stale_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "stale_reason" text;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "stale_note_id" uuid;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "replaced_by" text;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "replaced_by_note_id" uuid;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "replaced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD COLUMN "replaced_reason" text;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD CONSTRAINT "tethr_memory_notes_stale_note_id_tethr_memory_notes_id_fk" FOREIGN KEY ("stale_note_id") REFERENCES "public"."tethr_memory_notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tethr_memory_notes" ADD CONSTRAINT "tethr_memory_notes_replaced_by_note_id_tethr_memory_notes_id_fk" FOREIGN KEY ("replaced_by_note_id") REFERENCES "public"."tethr_memory_notes"("id") ON DELETE set null ON UPDATE no action;
