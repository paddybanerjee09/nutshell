ALTER TABLE "github_accepted_change"
  ADD COLUMN "source_digest" text CHECK ("source_digest" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
CREATE TABLE "agent_credential" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "repository_id" bigint NOT NULL REFERENCES "github_repository_association" ("repository_id") ON DELETE CASCADE,
  "connection_epoch" integer NOT NULL CHECK ("connection_epoch" > 0),
  "user_id" text NOT NULL,
  "github_id" text NOT NULL,
  "account_row_id" text REFERENCES "auth_account" ("id") ON DELETE SET NULL,
  "name" text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  "token_digest" text NOT NULL UNIQUE CHECK ("token_digest" ~ '^[0-9a-f]{64}$'),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  "revoked_by" text,
  CHECK ("created_at" < "expires_at" AND "expires_at" <= "created_at" + interval '720 hours')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_credential_scope_idx" ON "agent_credential" ("repository_id", "connection_epoch", "id");
--> statement-breakpoint
-- A transfer permanently withdraws the old Owner's delegation, including after a transfer back.
CREATE FUNCTION "revoke_owner_agents"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  UPDATE "agent_credential" SET "revoked_at" = clock_timestamp()
    WHERE "repository_id" = OLD."repository_id" AND "user_id" = OLD."user_id" AND "revoked_at" IS NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "agent_owner_changed" AFTER UPDATE OR DELETE ON "repository_membership"
  FOR EACH ROW WHEN (OLD."active" AND OLD."role" = 'owner')
  EXECUTE FUNCTION "revoke_owner_agents"();
--> statement-breakpoint
CREATE FUNCTION "revoke_unlinked_agents"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "agent_credential" SET "revoked_at" = clock_timestamp()
    WHERE "account_row_id" = OLD."id" AND "revoked_at" IS NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "agent_account_revoked" AFTER UPDATE ON "auth_account"
  FOR EACH ROW WHEN (OLD."provider_id" = 'github' AND
    (NEW."provider_id" <> OLD."provider_id" OR NEW."account_id" <> OLD."account_id" OR NEW."user_id" <> OLD."user_id"
      OR (OLD."access_token" IS NOT NULL AND NEW."access_token" IS NULL AND NEW."refresh_token" IS NULL)))
  EXECUTE FUNCTION "revoke_unlinked_agents"();
--> statement-breakpoint
-- The private raster and its metadata share a transaction, including retries and pending deletions.
CREATE TABLE "agent_image" (
  "id" text PRIMARY KEY CHECK ("id" ~ '^asset_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
  "repository_id" bigint NOT NULL,
  "connection_epoch" integer NOT NULL,
  "agent_id" uuid NOT NULL,
  "request_digest" text NOT NULL CHECK ("request_digest" ~ '^[0-9a-f]{64}$'),
  "evidence" jsonb NOT NULL,
  "mime_type" text NOT NULL CHECK ("mime_type" IN ('image/png', 'image/jpeg', 'image/webp')),
  "bytes" bytea NOT NULL CHECK (octet_length("bytes") BETWEEN 1 AND 8388608),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY ("repository_id", "connection_epoch", "agent_id")
    REFERENCES "agent_credential" ("repository_id", "connection_epoch", "id") ON DELETE CASCADE,
  CHECK (("evidence"->>'asset_id') IS NOT DISTINCT FROM "id" AND ("evidence"->>'agent_id') IS NOT DISTINCT FROM "agent_id"::text)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_image_request_idx" ON "agent_image" ("agent_id", "request_digest");
--> statement-breakpoint
CREATE INDEX "agent_image_scope_idx" ON "agent_image" ("repository_id", "connection_epoch", "created_at");
