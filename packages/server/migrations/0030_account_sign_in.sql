CREATE UNIQUE INDEX "auth_google_identity_unique" ON "auth_account" ("account_id") WHERE "provider_id" = 'google';
--> statement-breakpoint
CREATE UNIQUE INDEX "auth_google_user_unique" ON "auth_account" ("user_id") WHERE "provider_id" = 'google';
--> statement-breakpoint
CREATE UNIQUE INDEX "auth_credential_user_unique" ON "auth_account" ("user_id") WHERE "provider_id" = 'credential';
--> statement-breakpoint
CREATE UNIQUE INDEX "auth_credential_identity_unique" ON "auth_account" ("account_id") WHERE "provider_id" = 'credential';
