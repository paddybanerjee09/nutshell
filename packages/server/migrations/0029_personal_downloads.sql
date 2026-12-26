-- Personal downloads page by immutable creation order, independently of
-- the update order used in the shared workspace.
CREATE INDEX "team_task_creator_page_idx"
  ON "team_task" ("repository_id", "connection_epoch", "creator_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "team_note_creator_page_idx"
  ON "team_note" ("repository_id", "connection_epoch", "creator_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "chat_message_author_page_idx"
  ON "chat_message" ("room_id", "author_id", "sequence" DESC);
