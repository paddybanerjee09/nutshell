CREATE TABLE account_preferences (
  user_id text PRIMARY KEY REFERENCES auth_user (id) ON DELETE CASCADE,
  time_zone text NOT NULL DEFAULT 'UTC' CHECK (length(time_zone) BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE account_email_challenge (
  user_id text PRIMARY KEY REFERENCES auth_user (id) ON DELETE CASCADE,
  session_id text NOT NULL UNIQUE REFERENCES auth_session (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  digest text NOT NULL CHECK (length(digest) BETWEEN 43 AND 64),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')
);
