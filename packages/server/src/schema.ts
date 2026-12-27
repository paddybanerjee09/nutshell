import type { AgentEvidence, RepositoryChange, RepositoryProjection } from "@nutshell/core/snapshot";
import type { TeamNoteContent } from "@nutshell/core/team-note-content";
import { teamTaskStatuses } from "@nutshell/core/team-search";
import { mailStates, taskEventKinds } from "@nutshell/core/task-notifications";
import { roomKinds } from "@nutshell/core/messaging";
import type { WorkspaceRole } from "@nutshell/core/workspace-access";
import { sql } from "drizzle-orm";
import { bigint, boolean, customType, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ScreenshotDeclaration } from "./screenshot-assets.ts";
import type { MappedSource } from "./mapped-sources.ts";

const time = (name: string) => timestamp(name, { withTimezone: true });
const numericId = (name: string) => bigint(name, { mode: "number" });

export const user = pgTable("auth_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const session = pgTable("auth_session", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  expiresAt: time("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (table) => [index("auth_session_user_id_idx").on(table.userId)]);

export const accountPreferences = pgTable("account_preferences", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  timeZone: text("time_zone").notNull().default("UTC"),
});

export const hostedMailAttempt = pgTable("hosted_mail_attempt", {
  id: uuid("id").primaryKey().defaultRandom(),
  deliveryKey: text("delivery_key").notNull(),
  recipientKey: text("recipient_key").notNull(),
  purpose: text("purpose", { enum: ["verify", "reset", "address", "task"] }).notNull(),
  reservedAt: time("reserved_at").notNull().default(sql`clock_timestamp()`),
  outcome: text("outcome", { enum: ["pending", "accepted", "failed"] }).notNull().default("pending"),
}, (table) => [
  index("hosted_mail_time").on(table.reservedAt),
  index("hosted_mail_delivery").on(table.deliveryKey),
  uniqueIndex("hosted_mail_accepted").on(table.deliveryKey).where(sql`${table.outcome} = 'accepted'`),
]);

export const accountEmailChallenge = pgTable("account_email_challenge", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull().unique().references(() => session.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  digest: text("digest").notNull(),
  attempts: integer("attempts").notNull().default(0),
  createdAt: time("created_at").notNull().default(sql`clock_timestamp()`),
  expiresAt: time("expires_at").notNull(),
});

export const account = pgTable("auth_account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: time("access_token_expires_at"),
  refreshTokenExpiresAt: time("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (table) => [
  index("auth_account_user_id_idx").on(table.userId),
  uniqueIndex("auth_github_identity_unique").on(table.accountId).where(sql`${table.providerId} = 'github'`),
  uniqueIndex("auth_github_user_unique").on(table.userId).where(sql`${table.providerId} = 'github'`),
  uniqueIndex("auth_google_identity_unique").on(table.accountId).where(sql`${table.providerId} = 'google'`),
  uniqueIndex("auth_google_user_unique").on(table.userId).where(sql`${table.providerId} = 'google'`),
  uniqueIndex("auth_credential_user_unique").on(table.userId).where(sql`${table.providerId} = 'credential'`),
  uniqueIndex("auth_credential_identity_unique").on(table.accountId).where(sql`${table.providerId} = 'credential'`),
]);

export const githubSessionProof = pgTable("github_session_proof", {
  sessionId: text("session_id").primaryKey().references(() => session.id, { onDelete: "cascade" }),
  accountRowId: text("account_row_id").notNull().references(() => account.id, { onDelete: "cascade" }),
  githubId: text("github_id").notNull(),
  verifiedAt: time("verified_at").notNull().defaultNow(),
});

export const verification = pgTable("auth_verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: time("expires_at").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (table) => [index("auth_verification_identifier_idx").on(table.identifier)]);

export const installation = pgTable("provider_installation", {
  id: numericId("id").primaryKey(),
  active: boolean("active").notNull().default(true),
});

export const repository = pgTable("repository", {
  id: numericId("id").primaryKey(),
  installationId: numericId("installation_id").notNull().references(() => installation.id),
  name: text("name").notNull(),
  description: text("description").notNull(),
  active: boolean("active").notNull().default(true),
  connectionEpoch: integer("connection_epoch").notNull().default(1),
});

export const githubRepositoryAssociation = pgTable("github_repository_association", {
  repositoryId: numericId("repository_id").primaryKey().references(() => repository.id, { onDelete: "cascade" }),
  ownerId: numericId("owner_id").notNull(),
  repositoryNodeId: text("repository_node_id").notNull().unique(),
});

export const githubRevocationDelivery = pgTable("github_revocation_delivery", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["installation", "repository_selection", "repository", "account"] }).notNull(),
  scopeDigest: text("scope_digest").notNull(),
  receivedAt: time("received_at").notNull().defaultNow(),
});

export const githubPushDelivery = pgTable("github_push_delivery", {
  id: text("id").primaryKey(),
  source: text("source", { enum: ["webhook", "reconcile"] }).notNull().default("webhook"),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  installationId: numericId("installation_id").notNull(),
  ownerId: numericId("owner_id").notNull(),
  repositoryNodeId: text("repository_node_id").notNull(),
  connectionEpoch: integer("connection_epoch").notNull(),
  ref: text("ref").notNull(),
  revision: text("revision").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  policyVersion: integer("policy_version").notNull(),
  status: text("status", { enum: ["queued", "published", "obsolete", "invalid", "failed"] }).notNull().default("queued"),
  failureCode: text("failure_code"),
  attempts: integer("attempts").notNull().default(0),
  receivedAt: time("received_at").notNull().defaultNow(),
  availableAt: time("available_at").notNull().defaultNow(),
  processedAt: time("processed_at"),
}, (table) => [
  index("github_push_delivery_queue_idx").on(table.status, table.availableAt, table.receivedAt),
  uniqueIndex("github_push_delivery_reconcile_idx").on(table.repositoryId, table.connectionEpoch, table.ref, table.revision,
    table.schemaVersion, table.policyVersion).where(sql`source = 'reconcile' AND status = 'queued'`),
]);

export const githubPullCheckDelivery = pgTable("github_pull_check_delivery", {
  id: text("id").primaryKey(),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  installationId: numericId("installation_id").notNull(),
  ownerId: numericId("owner_id").notNull(),
  repositoryNodeId: text("repository_node_id").notNull(),
  connectionEpoch: integer("connection_epoch").notNull(),
  pullNumber: numericId("pull_number").notNull(),
  baseBranch: text("base_branch").notNull(),
  baseRevision: text("base_revision").notNull(),
  headRevision: text("head_revision").notNull(),
  policyVersion: integer("policy_version").notNull(),
  status: text("status", { enum: ["queued", "published", "obsolete", "failed"] }).notNull().default("queued"),
  checkRunId: numericId("check_run_id"),
  conclusion: text("conclusion", { enum: ["success", "failure"] }),
  failureCode: text("failure_code"),
  attempts: integer("attempts").notNull().default(0),
  receivedAt: time("received_at").notNull().defaultNow(),
  availableAt: time("available_at").notNull().defaultNow(),
  processedAt: time("processed_at"),
}, (table) => [index("github_pull_check_delivery_queue_idx").on(table.status, table.availableAt, table.receivedAt)]);

export const githubSnapshot = pgTable("github_snapshot", {
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  revision: text("revision").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  policyVersion: integer("policy_version").notNull(),
  projection: jsonb("projection").$type<RepositoryProjection>().notNull(),
  indexedAt: time("indexed_at").notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.repositoryId, table.connectionEpoch, table.revision, table.schemaVersion, table.policyVersion] })]);

export const githubIndexState = pgTable("github_index_state", {
  mappedSources: jsonb("mapped_sources").$type<MappedSource[]>(),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  headRevision: text("head_revision").notNull(),
  status: text("status", { enum: ["current", "invalid"] }).notNull(),
  indexedRevision: text("indexed_revision"),
  indexedSchemaVersion: integer("indexed_schema_version"),
  indexedPolicyVersion: integer("indexed_policy_version"),
}, (table) => [
  primaryKey({ columns: [table.repositoryId, table.connectionEpoch] }),
  foreignKey({ columns: [table.repositoryId, table.connectionEpoch, table.indexedRevision, table.indexedSchemaVersion, table.indexedPolicyVersion],
    foreignColumns: [githubSnapshot.repositoryId, githubSnapshot.connectionEpoch, githubSnapshot.revision, githubSnapshot.schemaVersion, githubSnapshot.policyVersion] }),
]);

export const githubAcceptedChange = pgTable("github_accepted_change", {
  precedingGaps: jsonb("preceding_gaps").$type<string[]>().notNull().default([]),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  id: text("id").notNull(),
  sourceRevision: text("source_revision").notNull(),
  sourceDigest: text("source_digest"),
  payload: jsonb("payload").$type<RepositoryChange>().notNull(),
  observedAt: time("observed_at").notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.repositoryId, table.connectionEpoch, table.id] })]);

export const agentCredential = pgTable("agent_credential", {
  id: uuid("id").primaryKey().defaultRandom(),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  userId: text("user_id").notNull(),
  githubId: text("github_id").notNull(),
  accountRowId: text("account_row_id").references(() => account.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  tokenDigest: text("token_digest").notNull().unique(),
  createdAt: time("created_at").notNull().defaultNow(),
  expiresAt: time("expires_at").notNull(),
  revokedAt: time("revoked_at"),
  revokedBy: text("revoked_by"),
}, (table) => [uniqueIndex("agent_credential_scope_idx").on(table.repositoryId, table.connectionEpoch, table.id)]);

const rasterBytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const agentImage = pgTable("agent_image", {
  id: text("id").primaryKey(),
  repositoryId: numericId("repository_id").notNull(),
  connectionEpoch: integer("connection_epoch").notNull(),
  agentId: uuid("agent_id").notNull(),
  requestDigest: text("request_digest").notNull(),
  evidence: jsonb("evidence").$type<AgentEvidence>().notNull(),
  mimeType: text("mime_type", { enum: ["image/png", "image/jpeg", "image/webp"] }).notNull(),
  bytes: rasterBytes("bytes").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.repositoryId, table.connectionEpoch, table.agentId],
    foreignColumns: [agentCredential.repositoryId, agentCredential.connectionEpoch, agentCredential.id] }).onDelete("cascade"),
  uniqueIndex("agent_image_request_idx").on(table.agentId, table.requestDigest),
  index("agent_image_scope_idx").on(table.repositoryId, table.connectionEpoch, table.createdAt),
]);

export const membership = pgTable("repository_membership", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  active: boolean("active").notNull().default(true),
  role: text("role").$type<WorkspaceRole>().notNull().default("viewer"),
  githubId: text("github_id"),
}, (table) => [
  primaryKey({ columns: [table.userId, table.repositoryId] }),
  uniqueIndex("workspace_owner_unique").on(table.repositoryId).where(sql`${table.active} AND ${table.role} = 'owner'`),
  uniqueIndex("workspace_member_unique").on(table.repositoryId, table.githubId).where(sql`${table.active} AND ${table.githubId} IS NOT NULL`),
]);

// Only pending offers live here. An owner offer requires a separate transfer acceptance.
export const workspaceOffer = pgTable("workspace_offer", {
  id: uuid("id").primaryKey().defaultRandom(),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  issuerGithubId: text("issuer_github_id").notNull(),
  githubId: text("github_id").notNull(),
  role: text("role").$type<WorkspaceRole>().notNull(),
  expiresAt: time("expires_at").notNull().default(sql`clock_timestamp() + interval '168 hours'`),
}, (table) => [
  uniqueIndex("workspace_invite_unique").on(table.repositoryId, table.connectionEpoch, table.githubId),
  uniqueIndex("workspace_transfer_unique").on(table.repositoryId, table.connectionEpoch).where(sql`${table.role} = 'owner'`),
  index("workspace_recipient_idx").on(table.githubId, table.expiresAt),
]);

export const workspaceAudit = pgTable("workspace_audit", {
  id: uuid("id").primaryKey().defaultRandom(),
  repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  action: text("action", { enum: ["bootstrap", "invite", "accept", "decline", "revoke", "role", "remove",
    "transfer", "accept-transfer", "cancel-transfer", "disconnect", "reconnect"] }).notNull(),
  actorGithubId: text("actor_github_id").notNull(),
  targetGithubId: text("target_github_id").notNull(),
  role: text("role").$type<WorkspaceRole>(),
  offerId: uuid("offer_id"),
  createdAt: time("created_at").notNull().default(sql`clock_timestamp()`),
}, (table) => [index("workspace_audit_scope_idx").on(table.repositoryId, table.createdAt)]);

export const fixtureTree = pgTable("fixture_tree", {
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  revision: text("revision").notNull(),
  files: jsonb("files").$type<{ path: string; body: string }[]>().notNull(),
}, (table) => [primaryKey({ columns: [table.repositoryId, table.revision] })]);

export const fixtureSnapshot = pgTable("fixture_snapshot", {
  repositoryId: numericId("repository_id").notNull(),
  revision: text("revision").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  policyVersion: integer("policy_version").notNull(),
  projection: jsonb("projection").$type<RepositoryProjection>().notNull(),
}, (table) => [
  primaryKey({ columns: [table.repositoryId, table.revision, table.schemaVersion, table.policyVersion] }),
  foreignKey({ columns: [table.repositoryId, table.revision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] })
    .onDelete("cascade"),
]);

export const fixtureHistoryEntry = pgTable("fixture_history_entry", {
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  sourceRevision: text("source_revision").notNull(),
  payload: jsonb("payload").$type<RepositoryChange>().notNull(),
  payloadSha256: text("payload_sha256").notNull(),
  entityLabels: jsonb("entity_labels").$type<{ id: string; title: string; kind: string; kindLabel: string }[]>().notNull(),
  observedAt: time("observed_at").notNull().defaultNow(),
  observation: text("observation", { enum: ["baseline", "indexed"] }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.repositoryId, table.id] }),
  index("fixture_history_recent_idx").on(table.repositoryId, table.observedAt.desc(), table.id),
]);

export const fixtureState = pgTable("fixture_state", {
  repositoryId: numericId("repository_id").primaryKey().references(() => repository.id, { onDelete: "cascade" }),
  headRevision: text("head_revision").notNull(),
  indexedRevision: text("indexed_revision"),
  indexedEpoch: integer("indexed_epoch"),
  indexedSchemaVersion: integer("indexed_schema_version"),
  indexedPolicyVersion: integer("indexed_policy_version"),
}, (table) => [
  foreignKey({ columns: [table.repositoryId, table.headRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
  foreignKey({
    columns: [table.repositoryId, table.indexedRevision, table.indexedSchemaVersion, table.indexedPolicyVersion],
    foreignColumns: [fixtureSnapshot.repositoryId, fixtureSnapshot.revision, fixtureSnapshot.schemaVersion, fixtureSnapshot.policyVersion],
  }),
]);

export const fixtureDelivery = pgTable("fixture_delivery", {
  id: text("id").primaryKey(),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  installationId: numericId("installation_id").notNull(),
  revision: text("revision").notNull(),
  connectionEpoch: integer("connection_epoch").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  policyVersion: integer("policy_version").notNull(),
  status: text("status", { enum: ["queued", "published", "obsolete", "invalid", "failed"] }).notNull().default("queued"),
  failureCode: text("failure_code"),
  attempts: integer("attempts").notNull().default(0),
  receivedAt: time("received_at").notNull().defaultNow(),
  availableAt: time("available_at").notNull().defaultNow(),
  processedAt: time("processed_at"),
}, (table) => [
  index("fixture_delivery_queue_idx").on(table.status, table.availableAt, table.receivedAt),
  index("fixture_delivery_revision_idx").on(table.repositoryId, table.revision, table.connectionEpoch),
]);

export const providerGrant = pgTable("local_provider_grant", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  canRead: boolean("can_read").notNull().default(false),
  canWrite: boolean("can_write").notNull().default(false),
  canConfigure: boolean("can_configure").notNull().default(false),
}, (table) => [primaryKey({ columns: [table.userId, table.repositoryId] })]);

export const fixtureSetupProposal = pgTable("fixture_setup_proposal", {
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  id: text("id").notNull().unique(),
  provider: text("provider", { enum: ["fixture"] }).notNull().default("fixture"),
  baseRevision: text("base_revision").notNull(),
  headRevision: text("head_revision").notNull(),
  checkedRevision: text("checked_revision").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  policyVersion: integer("policy_version").notNull(),
  mergedRevision: text("merged_revision"),
  deliveryId: text("delivery_id").notNull().unique(),
}, (table) => [
  primaryKey({ columns: [table.repositoryId, table.connectionEpoch] }),
  foreignKey({ columns: [table.repositoryId, table.baseRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
  foreignKey({ columns: [table.repositoryId, table.headRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
  foreignKey({ columns: [table.repositoryId, table.mergedRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
]);

export const markdownDraft = pgTable("markdown_draft", {
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  sourceRevision: text("source_revision").notNull(),
  sourceBlob: text("source_blob"),
  markdown: text("markdown").notNull(),
  version: integer("version").notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.repositoryId, table.connectionEpoch, table.userId, table.path] }),
  foreignKey({ columns: [table.repositoryId, table.sourceRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
]);

function connectedDocument() {
  return {
    repositoryId: numericId("repository_id").notNull().references(() => githubRepositoryAssociation.repositoryId, { onDelete: "cascade" }),
    connectionEpoch: integer("connection_epoch").notNull(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
  };
}

export const githubMarkdownDraft = pgTable("github_markdown_draft", {
  ...connectedDocument(),
  sourceRevision: text("source_revision").notNull(),
  sourceBlob: text("source_blob"),
  markdown: text("markdown").notNull(),
  version: integer("version").notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.repositoryId, t.connectionEpoch, t.userId, t.path] })]);

export const githubDraftProposal = pgTable("github_draft_proposal", {
  ...connectedDocument(),
  id: uuid("id").primaryKey(),
  baseRevision: text("base_revision").notNull(),
  defaultBranch: text("default_branch").notNull(),
  draftVersion: integer("draft_version").notNull(),
  digest: text("digest").notNull(),
  pullNumber: numericId("pull_number").notNull(),
  branch: text("branch").notNull(),
  headRevision: text("head_revision").notNull(),
  url: text("url").notNull(),
  status: text("status", { enum: ["open", "merged", "closed"] }).notNull(),
  mergeRevision: text("merge_revision"),
  createdAt: time("created_at").notNull().default(sql`clock_timestamp()`),
}, t => [
  uniqueIndex("github_draft_proposal_repository_id_pull_number_key").on(t.repositoryId, t.pullNumber),
  uniqueIndex("github_draft_open").on(t.repositoryId, t.connectionEpoch, t.userId, t.path).where(sql`status = 'open'`),
  index("github_draft_latest").on(t.repositoryId, t.connectionEpoch, t.userId, t.path, t.createdAt),
]);

export const fixtureDraftProposal = pgTable("fixture_draft_proposal", {
  id: text("id").primaryKey(),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  sourceBlob: text("source_blob"),
  draftVersion: integer("draft_version").notNull(),
  baseRevision: text("base_revision").notNull(),
  headRevision: text("head_revision").notNull(),
  previousHeadRevision: text("previous_head_revision"),
  checkedRevision: text("checked_revision").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  policyVersion: integer("policy_version").notNull(),
  mergedRevision: text("merged_revision"),
  deliveryId: text("delivery_id").notNull().unique(),
  createdAt: time("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("fixture_draft_proposal_open_idx").on(table.repositoryId, table.connectionEpoch, table.userId, table.path)
    .where(sql`${table.mergedRevision} is null`),
  index("fixture_draft_proposal_scope_idx").on(table.repositoryId, table.connectionEpoch, table.userId, table.path, table.createdAt),
  foreignKey({ columns: [table.repositoryId, table.baseRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
  foreignKey({ columns: [table.repositoryId, table.headRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
  foreignKey({ columns: [table.repositoryId, table.previousHeadRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
  foreignKey({ columns: [table.repositoryId, table.mergedRevision], foreignColumns: [fixtureTree.repositoryId, fixtureTree.revision] }),
]);

export { teamTaskStatuses };

export const teamTask = pgTable("team_task", {
  id: uuid("id").primaryKey(),
  scheduleVersion: integer("schedule_version").notNull().default(1),
  connectionEpoch: integer("connection_epoch").notNull().default(0),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  creatorId: text("creator_id").notNull().references(() => user.id),
  assigneeId: text("assignee_id").references(() => user.id),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  deadline: date("deadline", { mode: "string" }),
  status: text("status", { enum: teamTaskStatuses }).notNull().default("todo"),
  blocker: text("blocker"),
  entityIds: text("entity_ids").array().notNull().default(sql`'{}'`),
  issueNumbers: numericId("issue_numbers").array().notNull().default(sql`'{}'`),
  pullRequestNumbers: numericId("pull_request_numbers").array().notNull().default(sql`'{}'`),
  version: integer("version").notNull().default(1),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (table) => [
  index("team_task_scope_idx").on(table.repositoryId, table.connectionEpoch, table.updatedAt.desc(), table.id),
  index("team_task_creator_page_idx").on(table.repositoryId, table.connectionEpoch, table.creatorId, table.createdAt.desc(), table.id.desc()),
]);

function recipientScope() {
  return {
    repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
    connectionEpoch: integer("connection_epoch").notNull(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  };
}

export const taskNotificationPreferences = pgTable("task_notification_preferences", {
  ...recipientScope(),
  email: boolean("email").notNull().default(true),
  reminders: boolean("reminders").notNull().default(true),
}, t => [primaryKey({ columns: [t.repositoryId, t.connectionEpoch, t.userId] })]);

export const taskNotification = pgTable("task_notification", {
  ...recipientScope(),
  id: uuid("id").primaryKey().defaultRandom(),
  taskId: uuid("task_id").notNull(),
  taskVersion: integer("task_version").notNull(),
  kind: text("kind", { enum: taskEventKinds }).notNull(),
  deadline: date("deadline", { mode: "string" }),
  createdAt: time("created_at").notNull().defaultNow(),
  readAt: time("read_at"),
  hidden: boolean("hidden").notNull().default(false),
  mail: text("mail", { enum: mailStates }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: time("next_attempt_at").notNull().defaultNow(),
}, t => [
  uniqueIndex("task_notification_event").on(t.repositoryId, t.connectionEpoch, t.userId, t.taskId, t.taskVersion, t.kind),
  index("task_notification_inbox").on(t.repositoryId, t.connectionEpoch, t.userId, t.createdAt, t.id),
  index("task_notification_send").on(t.nextAttemptAt, t.id).where(sql`mail = 'queued'`),
]);

export const chatRoom = pgTable("chat_room", {
  id: uuid("id").primaryKey().defaultRandom(),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  connectionEpoch: integer("connection_epoch").notNull(),
  kind: text("kind", { enum: roomKinds }).notNull(),
  name: text("name"),
  creatorId: text("creator_id").references(() => user.id),
  nonce: uuid("nonce"),
  pairKey: text("pair_key"),
  lastSequence: integer("last_sequence").notNull().default(0),
  closed: boolean("closed").notNull().default(false),
  createdAt: time("created_at").notNull().defaultNow(),
}, t => [
  uniqueIndex("chat_board").on(t.repositoryId, t.connectionEpoch).where(sql`kind = 'board'`),
  uniqueIndex("chat_direct").on(t.repositoryId, t.connectionEpoch, t.pairKey).where(sql`kind = 'direct' AND NOT closed`),
  uniqueIndex("chat_group_create").on(t.repositoryId, t.connectionEpoch, t.creatorId, t.nonce),
]);

export const chatParticipant = pgTable("chat_participant", {
  participationId: uuid("participation_id").notNull().defaultRandom(),
  roomId: uuid("room_id").notNull().references(() => chatRoom.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  state: text("state", { enum: ["joined", "invited"] }).notNull().default("joined"),
  lead: boolean("lead").notNull().default(false),
  joinedAfter: integer("joined_after").notNull().default(0),
  readThrough: integer("read_through").notNull().default(0),
  joinedAt: time("joined_at").notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.roomId, t.userId] }),
  index("chat_participant_user").on(t.userId, t.roomId),
  uniqueIndex("chat_lead").on(t.roomId).where(sql`lead`),
]);

export const chatMessage = pgTable("chat_message", {
  roomId: uuid("room_id").notNull().references(() => chatRoom.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  authorId: text("author_id").notNull().references(() => user.id),
  githubId: text("github_id").notNull(),
  nonce: uuid("nonce").notNull(),
  body: text("body"),
  version: integer("version").notNull().default(1),
  createdAt: time("created_at").notNull().defaultNow(),
  editedAt: time("edited_at"),
}, t => [
  primaryKey({ columns: [t.roomId, t.sequence] }),
  uniqueIndex("chat_send").on(t.roomId, t.authorId, t.nonce),
  index("chat_author_recent").on(t.authorId, t.createdAt),
  index("chat_message_author_page_idx").on(t.roomId, t.authorId, t.sequence.desc()),
]);

export const teamNote = pgTable("team_note", {
  id: uuid("id").primaryKey(),
  connectionEpoch: integer("connection_epoch").notNull().default(0),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  creatorId: text("creator_id").notNull().references(() => user.id),
  title: text("title").notNull(),
  content: jsonb("content").$type<TeamNoteContent>().notNull(),
  version: integer("version").notNull().default(1),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (table) => [
  index("team_note_scope_idx").on(table.repositoryId, table.connectionEpoch, table.updatedAt.desc(), table.id),
  index("team_note_creator_page_idx").on(table.repositoryId, table.connectionEpoch, table.creatorId, table.createdAt.desc(), table.id.desc()),
]);

export const screenshotAsset = pgTable("screenshot_asset", {
  id: text("id").primaryKey(),
  repositoryId: numericId("repository_id").notNull().references(() => repository.id, { onDelete: "cascade" }),
  creatorId: text("creator_id").notNull().references(() => user.id),
  storageKey: uuid("storage_key").notNull().unique(),
  mimeType: text("mime_type", { enum: ["image/png", "image/jpeg", "image/webp"] }).notNull(),
  byteLength: integer("byte_length").notNull(),
  sha256: text("sha256").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  provenance: text("provenance", { enum: ["declared", "fixture_capture"] }).notNull(),
  declaration: jsonb("declaration").$type<ScreenshotDeclaration>(),
  captureRef: text("capture_ref").unique(),
  createdAt: time("created_at").notNull().defaultNow(),
});
