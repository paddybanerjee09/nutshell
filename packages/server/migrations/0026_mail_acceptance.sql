-- Local capture and an SMTP server accepting the envelope are different outcomes.
ALTER TABLE task_notification DROP CONSTRAINT task_notification_mail_check;
--> statement-breakpoint
ALTER TABLE task_notification ADD CONSTRAINT task_notification_mail_check
  CHECK (mail IN ('queued','captured','accepted','failed','cancelled','off','unverified'));
