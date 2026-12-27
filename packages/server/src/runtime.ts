import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import type { DownloadPage, DownloadRequest } from "@nutshell/core/personal-download";
import { accountCommandSchema, type AccountResult } from "@nutshell/core/account-controls";
import type { RepositoryProjection } from "@nutshell/core/snapshot";
import {
  canInWorkspace, connectionActionSchema, workspaceRequestSchema, type ConnectionAction, type WorkspaceAccess, type WorkspaceCommand,
  type WorkspaceInvite, type WorkspaceResult,
} from "@nutshell/core/workspace-access";
import { betterAuth } from "better-auth";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { and, asc, eq, exists, gt, isNotNull, ne, notExists, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { z } from "zod";
import { loadConfig } from "./config.ts";
import { changeControls, matchesAccountSession, readAccountDownload, readControls, sessionReference, workspaceReference } from "./account-controls.ts";
import type { ConnectedDraftScope } from "./connected-drafts.ts";
import type { GitHubDraftReadInput, GitHubDraftInput, GitHubDraftResult } from "./github-app-draft.ts";
import { accountEmail } from "./account-email.ts";
import { findAgentOwner, uploadAgentEvidence, type EvidenceScope } from "./agent-evidence.ts";
import { createEmailAuthOptions } from "./email-auth.ts";
import { createGitHubIdentityFlow } from "./github-identity-flow.ts";
import { hasGitHubProof } from "./github-session-proof.ts";
import { isGitHubRepositoryAdmin } from "./github-app-repository.ts";
import {
  applyWorkspaceCommand, listPendingInvites, readPendingInvite, readWorkspaceAccess, type WorkspaceActor,
} from "./workspace-membership.ts";
import { identityActor, identityConfirmation, linkedIdentityHandler } from "./identity-auth.ts";
import { sendAccountLink } from "./review-mail.ts";
import {
  createGitHubAppAdapter, createGitHubAppAuthOptions, createGitHubAppDrizzleTokenStore, createGitHubAppUserTokens,
} from "./github-app.ts";
import type { GitHubSetupReadResult, GitHubSetupResult } from "./github-app-setup.ts";
import { createGitHubLiveAccessResolver, type GitHubLiveAssociation } from "./github-live-access.ts";
import {
  createGitHubLiveOnboarding, type ConnectGitHubRepositoryInput, type ConnectGitHubRepositoryResult,
} from "./github-live-onboarding.ts";
import { personas } from "./local-fixtures.ts";
import {
  account, githubIndexState, githubRepositoryAssociation, githubSnapshot, installation, membership, providerGrant, repository, session, user,
  githubSessionProof, verification, workspaceAudit, workspaceOffer,
} from "./schema.ts";

function localPersonaPlugin(origin: string) {
  return {
    id: "nutshell-local-persona",
    endpoints: {
      selectNutshellPersona: createAuthEndpoint("/nutshell/persona", {
        method: "POST",
        requireRequest: true,
        body: z.strictObject({ persona: z.enum(["coordinator", "reader", "other"]) }),
        metadata: { noStore: true },
      }, async (context) => {
        const request = context.request;
        if (!request || request.headers.get("origin") !== origin || new URL(request.url).origin !== origin) {
          throw new APIError("FORBIDDEN", { message: "A same-origin local request is required." });
        }
        const adapter = context.context.internalAdapter;
        const identity = await adapter.findUserById(personas[context.body.persona].id);
        if (!identity) {
          throw new APIError("SERVICE_UNAVAILABLE", { message: "Run local setup to create the fixture identities." });
        }
        const createdSession = await adapter.createSession(identity.id);
        if (!createdSession) {
          throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not start the local session." });
        }
        await setSessionCookie(context, { session: createdSession, user: identity });
        return context.json({ ok: true });
      }),
    },
  } satisfies BetterAuthPlugin;
}

function createRuntime() {
  const config = loadConfig();
  function connections(max: number) {
    const pool = new pg.Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000, allowExitOnIdle: true, max });
    pool.on("error", () => console.error("An idle Nutshell database connection failed."));
    return pool;
  }
  const pool = connections(5);
  const db = drizzle(pool);
  // An address challenge holds a transaction across delivery. Budget commits
  // need independent capacity even when all request connections are occupied.
  const mailPool = config.deployment === "hosted" && config.smtp ? connections(1) : undefined;
  const mailDb = mailPool && drizzle(mailPool);
  const database = drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } });
  const app = config.mode === "live" ? config.githubApp : undefined;
  const mail = config.mode === "live" ? config.smtp ?? config.reviewMail : undefined;
  // Turning mail off must never select the legacy GitHub-only enrollment path on a host.
  const flow = app && (mail || config.deployment === "hosted")
    ? createGitHubIdentityFlow({ db, app, origin: config.origin, authSecret: config.authSecret }) : undefined;
  const baseAuth = config.mode === "live"
    ? betterAuth(mail || flow
      ? createEmailAuthOptions(config, { database, sendLink: async (email, purpose, url) => {
        if (!mail) throw new Error("Email is disabled.");
        await sendAccountLink(mail, email, purpose, url, config.origin, mailDb);
      }, identity: flow ? identityConfirmation(db, flow, config.enrollment) : undefined })
      : createGitHubAppAuthOptions({ origin: config.origin, authSecret: config.authSecret, app: config.githubApp! }, { database }))
    : betterAuth({
      database,
      baseURL: config.origin,
      secret: config.authSecret,
      trustedOrigins: [config.origin],
      advanced: {
        useSecureCookies: false,
        disableOriginCheck: false,
        disableCSRFCheck: false,
      },
      session: { cookieCache: { enabled: false } },
      plugins: [localPersonaPlugin(config.origin)],
    });
  const auth = flow ? { ...baseAuth, handler: linkedIdentityHandler(config.origin, flow,
    headers => baseAuth.api.getSession({ headers }), request => baseAuth.handler(request)) } : baseAuth;
  const githubAdapter = app ? createGitHubAppAdapter(app) : undefined;
  const github = app && githubAdapter ? {
    repository: githubAdapter.repository,
    setup: githubAdapter.setup,
    draft: githubAdapter.draft,
    async getAccessToken(userId: string) {
      const { secretConfig } = await auth.$context;
      return createGitHubAppUserTokens({
        app,
        store: createGitHubAppDrizzleTokenStore(db),
        encryptionKey: secretConfig,
      }).getAccessToken(userId);
    },
  } : undefined;
  const githubOnboarding = github && createGitHubLiveOnboarding(db, github, { requireProof: !!flow });
  return { db, auth, config, pool, mailDb, mailPool, github, githubOnboarding, flow };
}

let runtime: ReturnType<typeof createRuntime> | undefined;
type RuntimeDatabase = ReturnType<typeof createRuntime>["db"];

function getRuntime() {
  runtime ??= createRuntime();
  return runtime;
}

export function getAuth() {
  return getRuntime().auth;
}

export async function getSession(headers: Headers) {
  return getAuth().api.getSession({ headers });
}

export async function getAccountControls(headers: Headers) {
  const { db, config, flow } = getRuntime();
  if (config.mode !== "live" || !(config.smtp ?? config.reviewMail)) return null;
  const actor = identityActor(await getSession(headers));
  return actor ? readControls(db, actor, config.authSecret, !!flow, !!config.google) : null;
}

// Bound authenticated writes on this private instance. Email challenges additionally
// enforce persistent attempt and cooldown limits independently of this process.
function requestBudget(perMinute: number) {
  const requests = new Map<string, { until: number; count: number }>();
  return (userId: string) => {
    const now = Date.now();
    const previous = requests.get(userId);
    if (previous && previous.until > now) return ++previous.count <= perMinute;
    for (const [id, data] of requests) if (data.until <= now) requests.delete(id);
    if (requests.size >= 4096) return false;
    requests.set(userId, { until: now + 60_000, count: 1 });
    return true;
  };
}
const allowAccountChange = requestBudget(30);
const allowDownload = requestBudget(120);

export async function getPersonalDownload(headers: Headers, request: DownloadRequest,
  repositoryId?: string): Promise<DownloadPage | "limited" | null> {
  const { db, config, flow } = getRuntime();
  if (config.mode !== "live" || headers.get("origin") !== config.origin) return null;
  const actor = identityActor(await getSession(headers));
  if (!actor || !headers.get("x-nutshell-session")) return null;
  if (request.kind === "account") {
    if (repositoryId !== undefined || !(config.smtp ?? config.reviewMail) ||
        !matchesAccountSession(config.authSecret, actor, headers.get("x-nutshell-session"))) return null;
    return allowDownload(actor.userId) ? readAccountDownload(db, actor, !!flow) : "limited";
  }
  if (!config.githubApp || !repositoryId) return null;
  if (!allowDownload(actor.userId)) return "limited";
  // The provider check and transaction compare the exact session and connection again on every page.
  const { readWorkspaceDownload } = await import("./workspace-download.ts");
  return readWorkspaceDownload(headers, repositoryId, request);
}

export async function updateAccountControls(headers: Headers, input: unknown): Promise<AccountResult> {
  const { db, config, flow, mailDb } = getRuntime();
  const mail = config.mode === "live" ? config.smtp ?? config.reviewMail : undefined;
  if (config.mode !== "live" || !mail || headers.get("origin") !== config.origin) return { status: "denied" };
  const actor = identityActor(await getSession(headers));
  if (!actor || !matchesAccountSession(config.authSecret, actor, headers.get("x-nutshell-session"))) return { status: "denied" };
  if (!allowAccountChange(actor.userId)) return { status: "limited" };
  const parsed = accountCommandSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const command = parsed.data;
  if (!flow && ["unlink", "send-link", "verify-email"].includes(command.action)) return { status: "denied" };
  const status = command.action === "send-link" || command.action === "verify-email"
    ? await accountEmail(db, actor, command, config.authSecret, config.origin,
      (email, purpose, url) => sendAccountLink(mail, email, purpose, url, config.origin, mailDb))
    : await changeControls(db, actor, config.authSecret, command, !!config.google);
  if (status !== "ok") return { status };
  const account = await readControls(db, actor, config.authSecret, !!flow, !!config.google);
  return account ? { status, account } : { status: "denied" };
}

export async function getIdentityStatus(headers: Headers) {
  const { db, flow, github } = getRuntime();
  if (!github) return null;
  const auth = await getSession(headers);
  const actor = identityActor(auth);
  if (!auth || !actor) return null;
  const [link] = await linkedGitHubAccounts(db, actor.userId);
  const verified = Boolean(link) && (!flow || await hasGitHubProof(db, actor));
  return { name: auth.user.name, email: auth.user.emailVerified ? auth.user.email : null,
    linked: Boolean(link), verified, githubId: verified ? link!.accountId : null };
}

export async function getIdentityPreview(headers: Headers) {
  const { db, flow } = getRuntime();
  if (!flow) return null;
  const auth = await getSession(headers);
  const actor = identityActor(auth);
  const pending = await flow.preview(headers, actor);
  if (!pending) return null;
  const [link] = actor ? await linkedGitHubAccounts(db, actor.userId) : [];
  return { ...pending, email: auth?.user.emailVerified ? auth.user.email : null, linked: Boolean(link) };
}

export async function healthCheck(): Promise<void> {
  await getRuntime().db.select({ id: repository.id }).from(repository).limit(1);
}

export async function closeRuntime(): Promise<void> {
  const previous = runtime;
  runtime = undefined;
  await Promise.all([previous?.pool.end(), previous?.mailPool?.end()]);
}

export type Repository = { id: string; name: string; description: string; role?: string };

export type GitHubWorkspaceRead = {
  repository: Repository;
  editorSession?: string;
  sessionRef: string;
  userId: string;
  accessKey: string;
  snapshot: {
    status: "pending" | "current" | "stale" | "invalid";
    headRevision: string;
    revision: string | null;
    snapshot: RepositoryProjection | null;
    indexedAt: string | null;
  };
};

export function getFixtureDatabase() {
  const { config, db } = getRuntime();
  if (config.mode !== "local-alpha" || config.deployment !== "local") throw new Error("Fixture access requires local alpha mode.");
  return db;
}

export type RepositoryTransaction = Parameters<Parameters<RuntimeDatabase["transaction"]>[0]>[0];
export type FixtureTransaction = RepositoryTransaction;

export type GitHubIndexScope = GitHubLiveAssociation & { tx: RepositoryTransaction; ref: string; revision: string };

export function getLiveSyncRuntime() {
  const { db, github } = getRuntime();
  if (!github) throw new Error("GitHub synchronization requires live configuration.");
  return { db, provider: github.repository };
}

function activeInstallation() {
  return and(eq(installation.id, repository.installationId), eq(installation.active, true));
}

function activeMembership(userId: string) {
  return and(eq(membership.repositoryId, repository.id), eq(membership.userId, userId), eq(membership.active, true));
}

function readableGrant(userId: string) {
  return and(eq(providerGrant.repositoryId, repository.id), eq(providerGrant.userId, userId), eq(providerGrant.canRead, true));
}

function activeRepositoryFilter(userId: string, id?: number) {
  const { db } = getRuntime();
  return and(
    eq(repository.active, true),
    id === undefined ? undefined : eq(repository.id, id),
    exists(db.select({ id: installation.id }).from(installation).where(activeInstallation())),
    exists(db.select({ id: membership.repositoryId }).from(membership).where(activeMembership(userId))),
  );
}

function repositoryAccessFilter(userId: string, id?: number) {
  const { db } = getRuntime();
  return and(activeRepositoryFilter(userId, id),
    exists(db.select({ id: providerGrant.repositoryId }).from(providerGrant).where(readableGrant(userId))),
  );
}

export async function resolveRepositoryActor(headers: Headers) {
  const { db, config } = getRuntime();
  const actor = identityActor(await getSession(headers));
  if (!actor) return null;
  if (config.mode === "live" && (config.deployment === "hosted" || config.smtp || config.reviewMail) &&
      (!config.githubApp || !await hasGitHubProof(db, actor))) return null;
  return actor;
}

export type RepositoryActor = NonNullable<Awaited<ReturnType<typeof resolveRepositoryActor>>>;

function confirmation(actor: RepositoryActor, repositoryId: number, command: ConnectionAction) {
  const { action, connectionEpoch } = command;
  const installationId = action === "reconnect" ? command.installationId : null;
  const scope = JSON.stringify(["connection", action, repositoryId, connectionEpoch, installationId]);
  return { connectionEpoch, sessionRef: sessionReference(getRuntime().config.authSecret, actor, scope) };
}

export async function listGitHubConnections(headers: Headers) {
  const { githubOnboarding } = getRuntime();
  if (!githubOnboarding) return { status: "unavailable" } as const;
  const actor = await resolveRepositoryActor(headers);
  if (!actor) return { status: "unavailable" } as const;
  const list = await githubOnboarding.list(actor);
  if (list.status !== "ready") return list;
  return { ...list, candidates: list.candidates.map(({ reconnectEpoch, ...item }) => {
    if (!reconnectEpoch) return item;
    const reconnect = confirmation(actor, item.repositoryId, {
      action: "reconnect", connectionEpoch: reconnectEpoch, installationId: item.installationId,
    });
    return { ...item, reconnect };
  }) };
}

export async function connectGitHubRepository(headers: Headers, input: ConnectGitHubRepositoryInput): Promise<ConnectGitHubRepositoryResult> {
  const { githubOnboarding } = getRuntime();
  if (!githubOnboarding) return { status: "unavailable" };
  const actor = await resolveRepositoryActor(headers);
  return actor ? githubOnboarding.connect(actor, input) : { status: "unavailable" };
}

export async function lockRepositoryGrant(tx: FixtureTransaction, actor: RepositoryActor, repositoryId: number) {
  // Lock authorization facts so a concurrent revocation cannot commit before this operation.
  const [grant] = await tx.select({ canWrite: providerGrant.canWrite, canConfigure: providerGrant.canConfigure }).from(repository)
    .innerJoin(installation, activeInstallation()).innerJoin(membership, activeMembership(actor.userId))
    .innerJoin(providerGrant, readableGrant(actor.userId))
    .innerJoin(session, and(eq(session.userId, actor.userId), eq(session.id, actor.sessionId), gt(session.expiresAt, sql`now()`)))
    .where(and(eq(repository.id, repositoryId), eq(repository.active, true)))
    .for("share", { of: [session, membership, providerGrant] });
  return grant ? { canWrite: grant.canWrite, canConfigure: grant.canWrite && grant.canConfigure } : null;
}

export async function resolveRepositoryReadFilter(headers: Headers, id: string) {
  if (getRuntime().config.mode !== "local-alpha") return undefined;
  const numericId = Number(id);
  if (!/^[1-9]\d{0,15}$/u.test(id) || !Number.isSafeInteger(numericId)) return undefined;
  const actor = await resolveRepositoryActor(headers);
  return actor ? repositoryAccessFilter(actor.userId, numericId) : undefined;
}

async function authorizedGitHubRepositories(actor: RepositoryActor, id?: number): Promise<Repository[]> {
  const { db, github } = getRuntime();
  if (!github) return [];
  const [githubAccount, duplicate] = await linkedGitHubAccounts(db, actor.userId);
  if (!githubAccount || duplicate) return [];

  const associations = await liveAssociations(db, actor.userId, id);
  const resolver = createGitHubLiveAccessResolver({
    getAccessToken: github.getAccessToken,
    verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess,
  });
  const authorized: Repository[] = [];
  for (let offset = 0; offset < associations.length; offset += 4) {
    const batch = await Promise.all(associations.slice(offset, offset + 4).map(async (association) => {
      const result = await resolver.resolve({ userId: actor.userId, accountId: githubAccount.accountId, association });
      if (result.status !== "ready") return null;
      // Provider requests can finish after a local revocation or re-association. Recheck the exact local identity.
      const [current] = await currentGitHubRepository(db, actor, association, githubAccount);
      return current ? { id: String(association.repositoryId), name: current.name, description: current.description, role: result.access.role } : null;
    }));
    for (const row of batch) if (row) authorized.push(row);
  }
  return authorized;
}

type LinkedGitHubAccount = { id: string; accountId: string };

function linkedGitHubAccounts(db: Pick<RuntimeDatabase, "select">, userId: string) {
  return db.select({ id: account.id, accountId: account.accountId }).from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "github"))).limit(2);
}

function liveAssociations(db: RuntimeDatabase, userId: string, id?: number) {
  return db.select({
    repositoryId: repository.id, installationId: repository.installationId, ownerId: githubRepositoryAssociation.ownerId,
    repositoryNodeId: githubRepositoryAssociation.repositoryNodeId, connectionEpoch: repository.connectionEpoch,
  }).from(repository).innerJoin(githubRepositoryAssociation, eq(repository.id, githubRepositoryAssociation.repositoryId))
    .where(activeRepositoryFilter(userId, id)).orderBy(asc(repository.name), asc(repository.id));
}

function currentGitHubRepository(
  db: Pick<RuntimeDatabase, "select">, actor: RepositoryActor, association: GitHubLiveAssociation, linked: LinkedGitHubAccount,
) {
  const link = and(eq(account.userId, actor.userId), eq(account.providerId, "github"));
  return db.select({ name: repository.name, description: repository.description, workspaceRole: membership.role }).from(repository)
    .innerJoin(githubRepositoryAssociation, eq(repository.id, githubRepositoryAssociation.repositoryId))
    .innerJoin(installation, activeInstallation()).innerJoin(membership, activeMembership(actor.userId))
    .innerJoin(session, and(eq(session.userId, actor.userId), eq(session.id, actor.sessionId), gt(session.expiresAt, sql`clock_timestamp()`)))
    .innerJoin(account, and(link, eq(account.id, linked.id), eq(account.accountId, linked.accountId)))
    .where(and(eq(repository.id, association.repositoryId), eq(repository.active, true), eq(repository.installationId, association.installationId),
      eq(membership.githubId, linked.accountId),
      getRuntime().flow ? exists(db.select({ id: githubSessionProof.sessionId }).from(githubSessionProof).where(and(
        eq(githubSessionProof.sessionId, actor.sessionId), eq(githubSessionProof.accountRowId, linked.id),
        eq(githubSessionProof.githubId, linked.accountId)))) : undefined,
      eq(repository.connectionEpoch, association.connectionEpoch), eq(githubRepositoryAssociation.ownerId, association.ownerId),
      eq(githubRepositoryAssociation.repositoryNodeId, association.repositoryNodeId),
      notExists(db.select({ id: account.id }).from(account).where(and(link, ne(account.id, linked.id))))));
}

async function lockCurrentGitHubRepository(tx: RepositoryTransaction, actor: RepositoryActor, association: GitHubLiveAssociation,
  linked: LinkedGitHubAccount, messaging = false) {
  // Pin linked-account uniqueness and the active scope until the authorized action finishes.
  // Two people starting a DM need each other's foreign-key locks. NO KEY UPDATE
  // allows those but still serializes with profile changes, unlink and revocation.
  await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.userId)).for(messaging ? "no key update" : "update");
  const [current] = await currentGitHubRepository(tx, actor, association, linked).for("share", {
    of: [repository, githubRepositoryAssociation, installation, membership, session, account],
  });
  return current;
}

async function authorizeGitHubRepository(headers: Headers, repositoryId: string) {
  const { db, github } = getRuntime();
  if (!github || !/^[1-9]\d{0,15}$/u.test(repositoryId) || !Number.isSafeInteger(Number(repositoryId))) return null;
  const actor = await resolveRepositoryActor(headers);
  if (!actor) return null;

  const [linked, duplicate] = await linkedGitHubAccounts(db, actor.userId);
  if (!linked || duplicate) return null;
  const [association] = await liveAssociations(db, actor.userId, Number(repositoryId));
  if (!association) return null;
  const token = await github.getAccessToken(actor.userId);
  if (token.status !== "ready") return null;
  const resolver = createGitHubLiveAccessResolver({
    getAccessToken: async () => token, verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess,
  });
  const verified = await resolver.resolve({ userId: actor.userId, accountId: linked.accountId, association });
  if (verified.status !== "ready") return null;
  const { role, userId, identity } = verified.access;
  return { db, github, actor, linked, association, token: token.accessToken, role, identity, canWrite: verified.access.canWrite,
    canConfigure: isGitHubRepositoryAdmin(verified.access),
    expectation: { userId, ownerId: association.ownerId, nodeId: association.repositoryNodeId } };
}

type VerifiedRepository = NonNullable<Awaited<ReturnType<typeof authorizeGitHubRepository>>>;

// Check another person's provider grant only for a specific requested action.
// A roster read must never refresh every member's credentials.
async function workspaceTarget(access: VerifiedRepository, userId: string, purpose: "assignment" | "message") {
  const { db, github, actor, association, linked } = access;
  const [current] = await currentGitHubRepository(db, actor, association, linked);
  if (!current || !(purpose === "message"
    ? canInWorkspace(current.workspaceRole, "contact")
    : canInWorkspace(current.workspaceRole, "assign-task", { targetRole: "member" }))) return;
  const [target, duplicate] = await linkedGitHubAccounts(db, userId);
  if (!target || duplicate) return;
  const [eligible] = await db.select({ id: membership.userId }).from(membership)
    .where(and(eq(membership.repositoryId, association.repositoryId), eq(membership.active, true),
      ne(membership.role, "viewer"), eq(membership.userId, userId), eq(membership.githubId, target.accountId)));
  if (!eligible) return;
  const resolver = createGitHubLiveAccessResolver({ getAccessToken: github.getAccessToken,
    verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess });
  const grant = await resolver.resolve({ userId, accountId: target.accountId, association });
  return grant.status === "ready" ? { ...target, userId } : undefined;
}

type WorkspaceScope = EvidenceScope & { installationId: number; verifiedTarget?: string; sessionId: string };

// Authorize with GitHub first, then pin the matching local facts for the entire operation.
export async function withLiveWorkspace<T>(headers: Headers, repositoryId: string,
  run: (scope: WorkspaceScope, head: string | null) => Promise<T>, observeHead = false, targetUserId?: string | null,
  targetPurpose: "assignment" | "message" = "assignment") {
  const access = await authorizeGitHubRepository(headers, repositoryId);
  if (!access) return null;
  const { db, actor, association, linked, identity } = access;
  const target = targetUserId && targetUserId !== actor.userId ? await workspaceTarget(access, targetUserId, targetPurpose) : undefined;
  const head = observeHead ? await observeGitHubDefaultRevision(access) : null;
  if (observeHead && !head) return null;
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '10s', true)`);
    const current = await lockCurrentGitHubRepository(tx, actor, association, linked, targetPurpose === "message");
    if (!current) return null;
    let verifiedTarget: string | undefined;
    if (target) {
      const [match] = await tx.select({ id: account.userId }).from(account)
        .innerJoin(membership, and(eq(membership.userId, account.userId), eq(membership.githubId, account.accountId)))
        .where(and(eq(account.id, target.id), eq(account.userId, target.userId), eq(account.providerId, "github"),
          targetPurpose === "message" ? and(isNotNull(account.accessToken), isNotNull(account.refreshToken)) : undefined,
          eq(account.accountId, target.accountId), eq(membership.repositoryId, association.repositoryId),
          eq(membership.active, true), ne(membership.role, "viewer"))).for("share");
      verifiedTarget = match?.id;
    }
    return run({ tx, userId: actor.userId, sessionId: actor.sessionId, githubId: linked.accountId, role: current.workspaceRole,
      installationId: association.installationId, verifiedTarget,
      repositoryId: association.repositoryId, connectionEpoch: association.connectionEpoch, repositoryName: identity.owner + "/" + identity.name }, head);
  });
}

// This worker dependency only verifies the recipient. A browser read always
// requires its own session proof through withLiveWorkspace.
export function getTaskDeliveryRuntime() {
  const { github, db, config } = getRuntime();
  if (!github || config.mode !== "live") throw new Error("Connected delivery is unavailable.");
  return {
    db, mail: config.smtp ?? config.reviewMail,
    verify: (userId: string, accountId: string, association: GitHubLiveAssociation) =>
      createGitHubLiveAccessResolver({ getAccessToken: github.getAccessToken,
        verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess }).resolve({ userId, accountId, association })
        .then(result => result.status),
  };
}

// A delegated upload has no browser session. Never use this path for an interactive read.
export async function submitAgentUpload(repositoryId: string, token: string, input: Parameters<typeof uploadAgentEvidence>[2]) {
  const { db, github } = getRuntime();
  const id = Number(repositoryId);
  if (!github || !/^[1-9]\d{0,15}$/u.test(repositoryId) || !Number.isSafeInteger(id)) return null;
  const issuer = await findAgentOwner(db, id, token);
  if (!issuer) return null;
  const [linked, other] = await linkedGitHubAccounts(db, issuer.userId);
  if (!linked || other || linked.accountId !== issuer.githubId) return null;
  const [association] = await liveAssociations(db, issuer.userId, id);
  if (!association) return null;
  const resolver = createGitHubLiveAccessResolver({ getAccessToken: github.getAccessToken,
    verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess });
  const result = await resolver.resolve({ userId: issuer.userId, accountId: issuer.githubId, association });
  if (result.status !== "ready") return null;
  const { identity } = result.access;
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '10s', true)`);
    const [current] = await tx.select({ role: membership.role }).from(repository)
      .innerJoin(githubRepositoryAssociation, eq(repository.id, githubRepositoryAssociation.repositoryId))
      .innerJoin(installation, activeInstallation()).innerJoin(membership, activeMembership(issuer.userId))
      .innerJoin(account, and(eq(account.userId, issuer.userId), eq(account.id, linked.id),
        eq(account.providerId, "github"), eq(account.accountId, issuer.githubId)))
      .where(and(eq(repository.id, id), eq(repository.active, true), eq(repository.installationId, association.installationId),
        eq(repository.connectionEpoch, association.connectionEpoch), eq(membership.githubId, issuer.githubId), eq(membership.role, "owner"),
        eq(githubRepositoryAssociation.ownerId, association.ownerId), eq(githubRepositoryAssociation.repositoryNodeId, association.repositoryNodeId)))
      .for("share");
    if (!current) return null;
    return uploadAgentEvidence({ ...issuer, tx, role: current.role, repositoryId: id, connectionEpoch: association.connectionEpoch,
      repositoryName: identity.owner + "/" + identity.name }, token, input);
  });
}
type PendingInvite = WorkspaceInvite & { repositoryId: string; repositoryName: string; sessionRef: string };

function workspaceSession(actor: RepositoryActor, { repositoryId, connectionEpoch }: GitHubLiveAssociation) {
  return workspaceReference(getRuntime().config.authSecret, { ...actor, repositoryId, connectionEpoch });
}

function workspaceActor({ actor, linked, association, canConfigure }: VerifiedRepository): WorkspaceActor {
  return { ...actor, githubId: linked.accountId, accountRowId: linked.id, association,
    admin: canConfigure, requireProof: Boolean(getRuntime().flow) };
}

export async function getWorkspaceAccess(headers: Headers, repositoryId: string):
Promise<(WorkspaceAccess & { githubAdmin: boolean; sessionRef: string }) | null> {
  try {
    const access = await authorizeGitHubRepository(headers, repositoryId);
    if (!access) return null;
    const view = await readWorkspaceAccess(access.db, workspaceActor(access));
    if (!view) return null;
    const { association, actor } = access;
    return { ...view, githubAdmin: access.canConfigure, sessionRef: workspaceSession(actor, association),
      ...(canInWorkspace(view.role, "disconnect") && { disconnect: confirmation(actor, association.repositoryId,
        { action: "disconnect", connectionEpoch: association.connectionEpoch }) }) };
  } catch {
    return null;
  }
}

export async function changeGitHubConnection(headers: Headers, repositoryId: string, command: ConnectionAction):
Promise<ConnectGitHubRepositoryResult | { status: "disconnected"; repositoryId: string }> {
  const { config, githubOnboarding } = getRuntime();
  const parsed = connectionActionSchema.safeParse(command);
  const ref = headers.get("x-nutshell-session");
  if (!githubOnboarding || !parsed.success || !ref || headers.get("origin") !== config.origin ||
    !workspaceRequestSchema.shape.repositoryId.safeParse(repositoryId).success) return { status: "denied" };
  const input = parsed.data;
  const id = Number(repositoryId);
  if (input.action === "reconnect") {
    const actor = await resolveRepositoryActor(headers);
    if (!actor || ref !== confirmation(actor, id, input).sessionRef) return { status: "denied" };
    return githubOnboarding.reconnect(actor, { repositoryId: id, installationId: input.installationId,
      connectionEpoch: input.connectionEpoch });
  }

  const access = await authorizeGitHubRepository(headers, repositoryId);
  if (!access || ref !== confirmation(access.actor, id, input).sessionRef) return { status: "denied" };
  const { actor, association, linked, db } = access;
  if (input.connectionEpoch !== association.connectionEpoch) return { status: "conflict" };
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '15s', true)`);
    // Lock the user, installation and repository in the same order as connect.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.userId)).for("update");
    await tx.select({ id: installation.id }).from(installation).where(eq(installation.id, association.installationId)).for("share");
    await tx.select({ id: repository.id }).from(repository).where(eq(repository.id, id)).for("update");
    const current = await lockCurrentGitHubRepository(tx, actor, association, linked);
    if (!current || !canInWorkspace(current.workspaceRole, "disconnect")) return { status: "denied" } as const;
    const [retired] = await tx.update(repository).set({ active: false }).where(and(eq(repository.id, id),
      eq(repository.installationId, association.installationId), eq(repository.active, true),
      eq(repository.connectionEpoch, input.connectionEpoch))).returning({ epoch: repository.connectionEpoch });
    if (!retired) return { status: "conflict" } as const;
    await tx.insert(workspaceAudit).values({ repositoryId: id, connectionEpoch: input.connectionEpoch,
      action: "disconnect", role: "owner", actorGithubId: linked.accountId, targetGithubId: linked.accountId });
    return { status: "disconnected", repositoryId } as const;
  });
}

// An invitation permits checking only its own identity and repository. It is never
// a substitute for membership in the ordinary repository read path.
async function invitationContext(headers: Headers) {
  const { db, flow, github } = getRuntime();
  if (!github) return null;
  const actor = await resolveRepositoryActor(headers);
  if (!actor) return null;
  const [linked, duplicate] = await linkedGitHubAccounts(db, actor.userId);
  if (!linked || duplicate) return null;
  const githubId = linked.accountId;
  const resolver = createGitHubLiveAccessResolver({ getAccessToken: github.getAccessToken,
    verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess });
  return {
    db, githubId,
    async verify(repositoryId: number, id: string) {
      const [association] = await db.select({
        repositoryId: repository.id, installationId: repository.installationId, connectionEpoch: repository.connectionEpoch,
        ownerId: githubRepositoryAssociation.ownerId, repositoryNodeId: githubRepositoryAssociation.repositoryNodeId,
      }).from(workspaceOffer)
        .innerJoin(repository, and(eq(repository.id, workspaceOffer.repositoryId), eq(repository.active, true),
          eq(repository.connectionEpoch, workspaceOffer.connectionEpoch)))
        .innerJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
        .innerJoin(installation, activeInstallation())
        .where(and(eq(workspaceOffer.id, id), eq(workspaceOffer.repositoryId, repositoryId),
          eq(workspaceOffer.githubId, githubId), ne(workspaceOffer.role, "owner")));
      if (!association) return null;
      const grant = await resolver.resolve({ userId: actor.userId, accountId: githubId, association });
      if (grant.status === "unavailable" || grant.status === "reauthorize") throw new Error("Invitation verification unavailable");
      if (grant.status !== "ready") return null;
      const identity = grant.access.identity;
      return {
        scope: { ...actor, githubId, accountRowId: linked.id, admin: isGitHubRepositoryAdmin(grant.access),
          association, requireProof: !!flow },
        repositoryName: `${identity.owner}/${identity.name}`,
      };
    },
  };
}

export async function listWorkspaceInvites(headers: Headers): Promise<PendingInvite[]> {
  const context = await invitationContext(headers);
  if (!context) return [];
  const invites = await listPendingInvites(context.db, context.githubId);
  const results = [];
  for (let offset = 0; offset < invites.length; offset += 4) {
    const batch = invites.slice(offset, offset + 4);
    results.push(...await Promise.all(batch.map(async ({ repositoryId, id }) => ({
      repositoryId, id, verified: await context.verify(repositoryId, id),
    }))));
  }
  // Recheck local offers and session proof after all slower provider calls.
  const visible: PendingInvite[] = [];
  for (const { repositoryId, id, verified } of results) {
    if (!verified) continue;
    const current = await readPendingInvite(context.db, verified.scope, id);
    if (current) visible.push({ ...current, repositoryId: String(repositoryId), repositoryName: verified.repositoryName,
      sessionRef: workspaceSession(verified.scope, verified.scope.association) });
  }
  return visible;
}

async function eligibleTarget(access: VerifiedRepository, githubId: string, adminRequired: boolean) {
  const { db, github, association } = access;
  const owner = await readWorkspaceAccess(db, workspaceActor(access));
  if (owner?.role !== "owner" || githubId === owner.githubId) return null;
  if (adminRequired && !owner.members.some(member => member.githubId === githubId)) return null;
  const [target] = await db.select({ userId: account.userId, accountRowId: account.id }).from(account)
    .where(and(eq(account.providerId, "github"), eq(account.accountId, githubId)));
  if (!target) return null;
  const resolver = createGitHubLiveAccessResolver({ getAccessToken: github.getAccessToken,
    verifyCurrentUserAccess: github.repository.verifyCurrentUserAccess });
  const grant = await resolver.resolve({ userId: target.userId, accountId: githubId, association });
  return grant.status === "ready" && (!adminRequired || isGitHubRepositoryAdmin(grant.access)) ? target : null;
}

export async function changeWorkspaceAccess(headers: Headers, repositoryId: string, command: WorkspaceCommand): Promise<WorkspaceResult> {
  const parsed = workspaceRequestSchema.safeParse({ repositoryId, command });
  const ref = headers.get("x-nutshell-session");
  if (!parsed.success || !ref) return { status: "denied" };
  const request = parsed.data.command;
  try {
    // applyWorkspaceCommand locks this exact session, account and connection
    // epoch before accepting an offer or changing membership.
    if (request.action === "accept" || request.action === "decline") {
      const context = await invitationContext(headers);
      const verified = await context?.verify(Number(repositoryId), request.id);
      if (!context || !verified || ref !== workspaceSession(verified.scope, verified.scope.association)) return { status: "denied" };
      return await applyWorkspaceCommand(context.db, verified.scope, request);
    }
    const access = await authorizeGitHubRepository(headers, repositoryId);
    if (!access || ref !== workspaceSession(access.actor, access.association)) return { status: "denied" };
    if (request.action === "invite" || request.action === "transfer") {
      const target = await eligibleTarget(access, request.githubId, request.action === "transfer");
      if (!target) return { status: "denied" };
      return await applyWorkspaceCommand(access.db, workspaceActor(access), request, target);
    }
    return await applyWorkspaceCommand(access.db, workspaceActor(access), request);
  } catch {
    return { status: "unavailable" };
  }
}

async function observeGitHubDefaultRevision({ github, identity }: VerifiedRepository) {
  const revision = await github.repository.readDefaultRevision(identity, AbortSignal.timeout(20_000));
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(revision) && !/^0+$/u.test(revision) ? revision : null;
}

export async function withGitHubIndexAdmin<Result>(
  headers: Headers, repositoryId: string, enqueue: (scope: GitHubIndexScope) => Promise<Result>,
): Promise<Result | { status: "forbidden" | "unavailable" }> {
  try {
    const access = await authorizeGitHubRepository(headers, repositoryId);
    if (!access) return { status: "unavailable" };
    const { db, actor, linked, association, identity } = access;
    const [before] = await currentGitHubRepository(db, actor, association, linked);
    if (!before) return { status: "unavailable" };
    if (headers.get("x-nutshell-session") !== workspaceSession(actor, association) ||
        !access.canConfigure || !canInWorkspace(before.workspaceRole, "manage-settings")) return { status: "forbidden" };
    const revision = await observeGitHubDefaultRevision(access);
    if (!revision) return { status: "unavailable" };

    return await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '5s', true)`);
      const current = await lockCurrentGitHubRepository(tx, actor, association, linked);
      if (!current) return { status: "unavailable" };
      if (headers.get("x-nutshell-session") !== workspaceSession(actor, association) ||
          !canInWorkspace(current.workspaceRole, "manage-settings")) return { status: "forbidden" };
      return enqueue({ ...association, tx, ref: `refs/heads/${identity.defaultBranch}`, revision });
    });
  } catch {
    return { status: "unavailable" };
  }
}

export async function readGitHubSetup(headers: Headers, repositoryId: string): Promise<GitHubSetupReadResult> {
  try {
    const access = await authorizeGitHubRepository(headers, repositoryId);
    if (!access) return { status: "unavailable" };
    const { db, github, actor, linked, association, token, expectation } = access;
    const [before] = await currentGitHubRepository(db, actor, association, linked);
    if (!before) return { status: "unavailable" };
    const result = await github.setup.readSetup(token, association.installationId, association.repositoryId, expectation);
    const [after] = await currentGitHubRepository(db, actor, association, linked);
    if (!after) return { status: "unavailable" };
    return result.status === "ready" ? { ...result, canConfigure: result.canConfigure && access.canConfigure &&
      canInWorkspace(after.workspaceRole, "manage-settings") } : result;
  } catch {
    return { status: "unavailable" };
  }
}

export async function openGitHubSetup(headers: Headers, repositoryId: string, expectedSourceRevision: string): Promise<GitHubSetupResult> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(expectedSourceRevision)) return { status: "unavailable" };
  try {
    const access = await authorizeGitHubRepository(headers, repositoryId);
    if (!access) return { status: "unavailable" };
    const { db, github, actor, linked, association, token, expectation, canConfigure } = access;
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('lock_timeout', '5s', true), set_config('idle_in_transaction_session_timeout', '60s', true)`);
      const current = await lockCurrentGitHubRepository(tx, actor, association, linked);
      if (!current) return { status: "unavailable" };
      if (headers.get("x-nutshell-session") !== workspaceSession(actor, association) ||
          !canConfigure || !canInWorkspace(current.workspaceRole, "manage-settings")) return { status: "forbidden" };
      return github.setup.openSetup(token, association.installationId, association.repositoryId,
        { ...expectation, sourceRevision: expectedSourceRevision });
    });
  } catch {
    return { status: "unavailable" };
  }
}

function editorReference({ actor, association, linked }: VerifiedRepository) {
  return sessionReference(getRuntime().config.authSecret, actor,
    JSON.stringify(["editor", association.repositoryId, association.connectionEpoch, linked.id]));
}

// Read a proposed tree without holding a database lock over GitHub requests.
// The caller must recheck the pinned owner and index before returning a preview.
export async function readVisualCandidate(headers: Headers, repositoryId: string, pullNumber: number) {
  const access = await authorizeGitHubRepository(headers, repositoryId);
  if (!access || headers.get("x-nutshell-session") !== workspaceSession(access.actor, access.association)) return null;
  const { db, github, actor, linked, identity, association } = access;
  const [current] = await currentGitHubRepository(db, actor, association, linked);
  if (!current || !canInWorkspace(current.workspaceRole, "manage-agents")) return null;
  const [base] = await db.select({ revision: githubIndexState.indexedRevision }).from(githubIndexState).where(and(
    eq(githubIndexState.repositoryId, association.repositoryId), eq(githubIndexState.connectionEpoch, association.connectionEpoch),
    eq(githubIndexState.status, "current")));
  if (!base?.revision) return null;
  const expectedHead = await github.repository.observePullRequestHead(identity, pullNumber);
  const comparison = await github.repository.readPullRequestComparison(identity, {
    pullNumber, expectedHead, expectedBase: base.revision,
  }, AbortSignal.timeout(30_000));
  if (comparison.baseRevision !== base.revision || comparison.headRevision !== expectedHead) return null;
  return comparison;
}

type ProviderFields = "ownerId" | "nodeId" | "userId" | "defaultBranch";
export type EditorScope = ConnectedDraftScope & {
  defaultBranch: string;
  readTree: () => ReturnType<VerifiedRepository["github"]["repository"]["readImmutableTree"]>;
  readPull: (input: Omit<GitHubDraftReadInput, ProviderFields>) => Promise<GitHubDraftResult>;
  writePull: (input: Omit<GitHubDraftInput, ProviderFields>) => Promise<GitHubDraftResult>;
};

export async function withGitHubEditor<T>(headers: Headers, repositoryId: string, run: (scope: EditorScope) => Promise<T>) {
  const ref = headers.get("x-nutshell-session");
  if (!ref || (headers.has("origin") && headers.get("origin") !== getRuntime().config.origin)) return null;
  const access = await authorizeGitHubRepository(headers, repositoryId);
  if (!access?.canWrite || ref !== editorReference(access)) return null;
  const { db, actor, linked, association, github, identity, token, expectation } = access;
  const headRevision = await observeGitHubDefaultRevision(access);
  if (!headRevision) return null;
  const { installationId, repositoryId: id, connectionEpoch } = association;
  const { defaultBranch } = identity;
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '10s', true)`);
    const current = await lockCurrentGitHubRepository(tx, actor, association, linked);
    if (!current || !canInWorkspace(current.workspaceRole, "propose-change", { canWriteGitHub: access.canWrite })) return null;
    // Keep the token and provider identity inside this boundary. The adapter
    // verifies both afresh before touching an author branch.
    return run({
      tx, repositoryId: id, connectionEpoch, userId: actor.userId, role: current.workspaceRole,
      canWrite: access.canWrite, defaultBranch, headRevision,
      readTree: () => github.repository.readImmutableTree(identity, headRevision, AbortSignal.timeout(30_000)),
      readPull: input => github.draft.readDraft(token, installationId, id, { ...input, ...expectation, defaultBranch }),
      writePull: input => github.draft.openDraft(token, installationId, id, { ...input, ...expectation, defaultBranch }),
    });
  });
}

export async function readGitHubWorkspace(headers: Headers, repositoryId: string): Promise<GitHubWorkspaceRead | null> {
  try {
    const scope = await authorizeGitHubRepository(headers, repositoryId);
    if (!scope) return null;
    const { db, actor, linked, association, role } = scope;
    const [before] = await currentGitHubRepository(db, actor, association, linked);
    if (!before) return null;
    const headRevision = await observeGitHubDefaultRevision(scope);
    if (!headRevision) return null;

    // Fetch content in the same statement that rechecks authorization and the exact association after the provider read.
    const authorized = currentGitHubRepository(db, actor, association, linked).as("authorized_github_repository");
    const [current] = await db.select({
      name: authorized.name, description: authorized.description, head: githubIndexState.headRevision, indexStatus: githubIndexState.status,
      workspaceRole: authorized.workspaceRole,
      revision: githubSnapshot.revision, snapshot: githubSnapshot.projection, indexedAt: githubSnapshot.indexedAt,
    }).from(authorized).leftJoin(githubIndexState, and(eq(githubIndexState.repositoryId, association.repositoryId),
      eq(githubIndexState.connectionEpoch, association.connectionEpoch)))
      .leftJoin(githubSnapshot, and(eq(githubSnapshot.repositoryId, githubIndexState.repositoryId),
        eq(githubSnapshot.connectionEpoch, githubIndexState.connectionEpoch), eq(githubSnapshot.revision, githubIndexState.indexedRevision),
        eq(githubSnapshot.schemaVersion, githubIndexState.indexedSchemaVersion), eq(githubSnapshot.policyVersion, githubIndexState.indexedPolicyVersion)));
    if (!current) return null;

    const { name, description, head, indexStatus, revision, snapshot, indexedAt } = current;
    let status: GitHubWorkspaceRead["snapshot"]["status"] = revision === null ? "pending" : "stale";
    if (indexStatus === "invalid" && head === headRevision) status = "invalid";
    else if (revision === headRevision) status = "current";
    return {
      repository: { id: repositoryId, name, description, role }, userId: actor.userId, sessionRef: workspaceSession(actor, association),
      ...(canInWorkspace(current.workspaceRole, "propose-change", { canWriteGitHub: scope.canWrite })
        ? { editorSession: editorReference(scope) } : {}),
      accessKey: association.connectionEpoch + ":" + current.workspaceRole,
      snapshot: { status, headRevision, revision, snapshot, indexedAt: indexedAt?.toISOString() ?? null },
    };
  } catch {
    return null;
  }
}

async function authorizedRepositories(userId: string, id?: number): Promise<Repository[]> {
  const rows = await getRuntime().db.select({
    id: repository.id, name: repository.name, description: repository.description,
  }).from(repository).where(repositoryAccessFilter(userId, id))
    .orderBy(asc(repository.name), asc(repository.id));

  return rows.map((row) => ({ ...row, id: String(row.id) }));
}

export async function listRepositories(headers: Headers): Promise<Repository[] | null> {
  const actor = await resolveRepositoryActor(headers);
  if (!actor) return null;
  return getRuntime().config.mode === "live"
    ? authorizedGitHubRepositories(actor)
    : authorizedRepositories(actor.userId);
}

export async function readRepository(headers: Headers, id: string): Promise<Repository | null> {
  if (getRuntime().config.mode === "live") {
    const numericId = Number(id);
    if (!/^[1-9]\d{0,15}$/u.test(id) || !Number.isSafeInteger(numericId)) return null;
    const actor = await resolveRepositoryActor(headers);
    if (!actor) return null;
    const [result] = await authorizedGitHubRepositories(actor, numericId);
    return result ?? null;
  }
  const filter = await resolveRepositoryReadFilter(headers, id);
  if (!filter) return null;
  const [result] = await getRuntime().db.select({ name: repository.name, description: repository.description })
    .from(repository).where(filter);
  return result ? { id, ...result } : null;
}
