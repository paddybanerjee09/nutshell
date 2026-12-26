ALTER TABLE "repository_membership"
  ADD COLUMN "role" text NOT NULL DEFAULT 'viewer' CHECK ("role" IN ('owner', 'manager', 'member', 'viewer')),
  ADD COLUMN "github_id" text CHECK ("github_id" ~ '^[1-9][0-9]{0,15}$' AND "github_id"::numeric <= 9007199254740991),
  ADD CONSTRAINT "workspace_role_requires_identity" CHECK ("role" = 'viewer' OR "github_id" IS NOT NULL);
--> statement-breakpoint
-- Preserve explicit GitHub bindings only. Neither a provider role nor a fixture grant establishes ownership.
UPDATE "repository_membership" AS m
SET "github_id" = a."account_id"
FROM "auth_account" AS a, "github_repository_association" AS g
WHERE g."repository_id" = m."repository_id" AND a."user_id" = m."user_id" AND a."provider_id" = 'github'
  AND CASE WHEN a."account_id" ~ '^[1-9][0-9]{0,15}$' THEN a."account_id"::numeric <= 9007199254740991 ELSE false END;
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_owner_unique" ON "repository_membership" ("repository_id") WHERE "active" AND "role" = 'owner';
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_unique" ON "repository_membership" ("repository_id", "github_id") WHERE "active" AND "github_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "workspace_offer" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "repository_id" bigint NOT NULL REFERENCES "github_repository_association" ("repository_id") ON DELETE CASCADE,
  "connection_epoch" integer NOT NULL CHECK ("connection_epoch" > 0),
  "issuer_github_id" text NOT NULL CHECK ("issuer_github_id" ~ '^[1-9][0-9]{0,15}$' AND "issuer_github_id"::numeric <= 9007199254740991),
  "github_id" text NOT NULL CHECK ("github_id" ~ '^[1-9][0-9]{0,15}$' AND "github_id"::numeric <= 9007199254740991),
  "role" text NOT NULL CHECK ("role" IN ('owner', 'manager', 'member', 'viewer')),
  "expires_at" timestamptz NOT NULL DEFAULT clock_timestamp() + interval '168 hours',
  CHECK ("issuer_github_id" <> "github_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invite_unique" ON "workspace_offer" ("repository_id", "connection_epoch", "github_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_transfer_unique" ON "workspace_offer" ("repository_id", "connection_epoch") WHERE "role" = 'owner';
--> statement-breakpoint
CREATE INDEX "workspace_recipient_idx" ON "workspace_offer" ("github_id", "expires_at");
--> statement-breakpoint
CREATE TABLE "workspace_audit" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "repository_id" bigint NOT NULL REFERENCES "github_repository_association" ("repository_id") ON DELETE CASCADE,
  "connection_epoch" integer NOT NULL CHECK ("connection_epoch" > 0),
  "action" text NOT NULL CHECK ("action" IN ('bootstrap', 'invite', 'accept', 'decline', 'revoke', 'role', 'remove',
    'transfer', 'accept-transfer', 'cancel-transfer')),
  "actor_github_id" text NOT NULL,
  "target_github_id" text NOT NULL,
  "role" text CHECK ("role" IN ('owner', 'manager', 'member', 'viewer')),
  "offer_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE INDEX "workspace_audit_scope_idx" ON "workspace_audit" ("repository_id", "created_at");
