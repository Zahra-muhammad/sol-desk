CREATE TABLE "chats" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text DEFAULT 'New chat' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "chat_id" text;--> statement-breakpoint
CREATE INDEX "chats_updated_at_idx" ON "chats" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "chat_messages_chat_idx" ON "chat_messages" USING btree ("chat_id","id");--> statement-breakpoint
-- Existing messages move into one chat, so nothing is lost.
INSERT INTO "chats" ("id", "title", "created_at", "updated_at")
SELECT 'c_first', 'First chat', min("created_at"), max("created_at") FROM "chat_messages" HAVING count(*) > 0;--> statement-breakpoint
UPDATE "chat_messages" SET "chat_id" = 'c_first' WHERE "chat_id" IS NULL;
