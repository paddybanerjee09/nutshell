ALTER TABLE team_task ADD COLUMN schedule_version integer NOT NULL DEFAULT 1 CHECK (schedule_version > 0);
--> statement-breakpoint
-- Unrelated title edits must not repeat a reminder. Include releases made by the
-- workspace trigger and make returning to a previous date a distinct schedule.
CREATE FUNCTION bump_task_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.assignee_id IS DISTINCT FROM NEW.assignee_id OR OLD.deadline IS DISTINCT FROM NEW.deadline
    OR (OLD.status = 'done' AND NEW.status <> 'done') THEN
    NEW.schedule_version := OLD.schedule_version + 1;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_schedule_change BEFORE UPDATE ON team_task
  FOR EACH ROW WHEN (OLD.connection_epoch > 0) EXECUTE FUNCTION bump_task_schedule();
--> statement-breakpoint
CREATE TABLE task_notification_preferences (
  repository_id bigint NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
  connection_epoch integer NOT NULL CHECK (connection_epoch > 0),
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  email boolean NOT NULL DEFAULT true,
  reminders boolean NOT NULL DEFAULT true,
  PRIMARY KEY (repository_id, connection_epoch, user_id)
);
--> statement-breakpoint
-- Keep no copy of the task text or email address. A task can be deleted while
-- its recipient still has an unread event, so resolve the title only on read.
CREATE TABLE task_notification (
  repository_id bigint NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
  connection_epoch integer NOT NULL CHECK (connection_epoch > 0),
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  task_version integer NOT NULL CHECK (task_version > 0),
  kind text NOT NULL CHECK (kind IN ('assigned','unassigned','deadline','due-soon','overdue','blocked','status','completed','deleted')),
  deadline date,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  hidden boolean NOT NULL DEFAULT false,
  mail text NOT NULL DEFAULT 'queued' CHECK (mail IN ('queued','captured','failed','cancelled','off','unverified')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_attempt_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX task_notification_event ON task_notification
  (repository_id, connection_epoch, user_id, task_id, task_version, kind);
--> statement-breakpoint
CREATE INDEX task_notification_inbox ON task_notification
  (repository_id, connection_epoch, user_id, created_at, id);
--> statement-breakpoint
CREATE INDEX task_notification_send ON task_notification (next_attempt_at, id) WHERE mail = 'queued';
--> statement-breakpoint
CREATE FUNCTION withdraw_task_alerts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.active AND NEW.role <> 'viewer'
    AND NEW.github_id IS NOT DISTINCT FROM OLD.github_id AND NEW.user_id = OLD.user_id
    AND NEW.repository_id = OLD.repository_id THEN RETURN NULL; END IF;
  UPDATE task_notification SET hidden = true,
    mail = CASE WHEN mail IN ('queued','failed','unverified') THEN 'cancelled' ELSE mail END
    WHERE user_id = OLD.user_id AND repository_id = OLD.repository_id AND NOT hidden;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_recipient_withdrawal AFTER UPDATE OR DELETE ON repository_membership
  FOR EACH ROW WHEN (OLD.active) EXECUTE FUNCTION withdraw_task_alerts();
