-- Only the isolated fixture provider could create existing records. Never adopt
-- its rows into a GitHub connection, including one with the same numeric ID.
ALTER TABLE "team_task"
  ADD COLUMN "connection_epoch" integer NOT NULL DEFAULT 0 CHECK ("connection_epoch" >= 0),
  ALTER COLUMN "assignee_id" DROP NOT NULL,
  ADD CHECK ("connection_epoch" > 0 OR "assignee_id" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "team_note" ADD COLUMN "connection_epoch" integer NOT NULL DEFAULT 0 CHECK ("connection_epoch" >= 0);
--> statement-breakpoint
DROP INDEX "team_task_scope_idx";
--> statement-breakpoint
CREATE INDEX "team_task_scope_idx" ON "team_task" ("repository_id", "connection_epoch", "updated_at" DESC, "id");
--> statement-breakpoint
DROP INDEX "team_note_scope_idx";
--> statement-breakpoint
CREATE INDEX "team_note_scope_idx" ON "team_note" ("repository_id", "connection_epoch", "updated_at" DESC, "id");
--> statement-breakpoint
-- Losing eligibility releases current work in the same transaction. Keep the
-- date, blocker, creator and links, and make an open editor reconcile its version.
CREATE FUNCTION "release_workspace_tasks"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.active AND NEW.role <> 'viewer'
    AND NEW.github_id IS NOT DISTINCT FROM OLD.github_id AND NEW.user_id = OLD.user_id
    AND NEW.repository_id = OLD.repository_id THEN RETURN NULL; END IF;
  UPDATE team_task t SET assignee_id = NULL, version = version + 1, updated_at = clock_timestamp()
    FROM repository r WHERE t.repository_id = OLD.repository_id AND r.id = t.repository_id
    AND t.connection_epoch = r.connection_epoch AND t.connection_epoch > 0
    AND t.assignee_id = OLD.user_id AND t.status <> 'done';
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "release_ineligible_assignments" AFTER UPDATE OR DELETE ON "repository_membership"
  FOR EACH ROW WHEN (OLD.active AND OLD.role <> 'viewer')
  EXECUTE FUNCTION "release_workspace_tasks"();
