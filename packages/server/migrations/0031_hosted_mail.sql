-- Spend capacity before the SMTP call. An uncertain attempt still counts.
CREATE TABLE hosted_mail_attempt (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_key text NOT NULL,
  recipient_key text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset', 'address', 'task')),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'accepted', 'failed'))
);
--> statement-breakpoint
CREATE INDEX hosted_mail_time ON hosted_mail_attempt (reserved_at);
--> statement-breakpoint
CREATE INDEX hosted_mail_delivery ON hosted_mail_attempt (delivery_key);
--> statement-breakpoint
CREATE UNIQUE INDEX hosted_mail_accepted ON hosted_mail_attempt (delivery_key) WHERE outcome = 'accepted';
