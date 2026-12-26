CREATE UNIQUE INDEX "auth_github_identity_unique" ON "auth_account" ("account_id") WHERE "provider_id" = 'github';
--> statement-breakpoint
CREATE UNIQUE INDEX "auth_github_user_unique" ON "auth_account" ("user_id") WHERE "provider_id" = 'github';
--> statement-breakpoint
CREATE TABLE "github_session_proof" (
  "session_id" text PRIMARY KEY REFERENCES "auth_session" ("id") ON DELETE CASCADE,
  "account_row_id" text NOT NULL REFERENCES "auth_account" ("id") ON DELETE CASCADE,
  "github_id" text NOT NULL,
  "verified_at" timestamptz NOT NULL DEFAULT now()
);
