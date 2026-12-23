ALTER TABLE "refresh_candidate" ADD COLUMN "requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refresh_candidate" ADD COLUMN "requested_by" integer;