CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text DEFAULT 'untitled' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"color" text DEFAULT '#ffc93c' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" DROP CONSTRAINT "items_project_check";--> statement-breakpoint
ALTER TABLE "time_entries" DROP CONSTRAINT "time_entries_project_check";--> statement-breakpoint
CREATE INDEX "projects_synced_at_idx" ON "projects" USING btree ("synced_at");--> statement-breakpoint
INSERT INTO "projects" ("id", "name", "notes", "color", "position")
SELECT 'p1', coalesce((SELECT "p1_name" FROM "settings" WHERE "id" = 1), 'project one'), coalesce((SELECT "p1_notes" FROM "settings" WHERE "id" = 1), ''), '#ffc93c', 0
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "projects" ("id", "name", "notes", "color", "position")
SELECT 'p2', coalesce((SELECT "p2_name" FROM "settings" WHERE "id" = 1), 'project two'), coalesce((SELECT "p2_notes" FROM "settings" WHERE "id" = 1), ''), '#ff6fc1', 1
ON CONFLICT DO NOTHING;
