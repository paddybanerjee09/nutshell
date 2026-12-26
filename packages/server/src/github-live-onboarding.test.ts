import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { expect, test, vi } from "vitest";
import type { GitHubAppUserTokenResult } from "./github-app-auth-tokens.ts";
import type { GitHubRepositoryAccess } from "./github-app-repository.ts";
import { GitHubTransportError } from "./github-app-transport.ts";
import { createGitHubLiveOnboarding } from "./github-live-onboarding.ts";

const actor = { userId: "app-user", sessionId: "app-session" };
const accessToken = "ghu_controlled_access";
const accountId = "7654321";
const input = { repositoryId: 840123, installationId: 981456 };
const identity = {
  id: input.repositoryId, installationId: input.installationId, ownerId: 45632, nodeId: "R_verified_node",
  owner: "project-owner", name: "project-repository", defaultBranch: "trunk",
};
const admin: GitHubRepositoryAccess = { userId: Number(accountId), identity, role: "admin", canRead: true, canWrite: true, canConfigure: true };
const readOnly: GitHubRepositoryAccess = { ...admin, role: "read", canWrite: false, canConfigure: false };
const discovery = {
  userId: Number(accountId), installationUrl: "https://github.com/apps/nutshell-sandbox/installations/new",
  candidates: [{ ...input, owner: identity.owner, name: identity.name }],
};

function controlledDatabase(requireProof = false) {
  const state = {
    linked: [["linked-row", accountId]], signedIn: true, proof: false, availableLease: true,
    install: undefined as boolean | undefined,
    repository: undefined as { active: boolean; installationId: number; epoch: number } | undefined,
    association: undefined as { ownerId: number; nodeId: string } | undefined,
    member: undefined as { active: boolean; githubId: string | null; role: string } | undefined,
    priorOwner: false, bootstrapped: false, insertAssociation: true, insertOwner: true, insertAudit: true,
  };
  const statements: { sql: string; parameters: unknown[] }[] = [];
  const query = async (query: string | { text: string }, parameters: unknown[] = []): Promise<{ rows: unknown[] }> => {
    const sql = typeof query === "string" ? query : query.text;
    statements.push({ sql, parameters });
    if (sql.includes('"github_session_proof"')) return { rows: state.proof ? [[actor.sessionId]] : [] };
    if (sql.includes('from "auth_account"')) return { rows: state.linked };
    if (sql.includes('from "auth_user"')) return { rows: [[actor.userId]] };
    if (sql.includes('from "auth_session"')) return { rows: state.signedIn ? [[actor.sessionId]] : [] };
    if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ locked: state.availableLease }] };
    if (sql.includes('from "provider_installation"')) return { rows: state.install === undefined ? [] : [[state.install]] };
    if (sql.startsWith('select "connection_epoch"')) return { rows: state.repository ? [[state.repository.epoch]] : [] };
    if (sql.includes('from "repository"')) {
      const repo = state.repository;
      return { rows: repo ? [[repo.active, repo.installationId, repo.epoch]] : [] };
    }
    if (sql.includes('from "github_repository_association"')) {
      return { rows: state.association ? [[state.association.ownerId, state.association.nodeId]] : [] };
    }
    if (sql.includes('from "repository_membership"')) {
      if (parameters.includes("owner")) return { rows: state.priorOwner ? [["prior-owner"]] : [] };
      const member = state.member;
      return { rows: member ? [[member.active, member.githubId, member.role]] : [] };
    }
    if (sql.includes('from "workspace_audit"')) return { rows: state.bootstrapped ? [[input.repositoryId]] : [] };
    if (sql.startsWith('insert into "repository"')) return { rows: [[1]] };
    if (sql.startsWith('insert into "github_repository_association"') && !state.insertAssociation) return { rows: [] };
    if (sql.startsWith('insert into "repository_membership"') && !state.insertOwner) return { rows: [] };
    if (sql.startsWith('insert into "workspace_audit"') && !state.insertAudit) throw new Error("Audit unavailable");
    if (sql.startsWith("insert into")) return { rows: [[input.repositoryId]] };
    return { rows: [] };
  };
  const getAccessToken = vi.fn(async (): Promise<GitHubAppUserTokenResult> => ({ status: "ready", accessToken, accountId }));
  const discoverConnections = vi.fn(async () => discovery);
  const verifyCurrentUserAccess = vi.fn(async (): Promise<GitHubRepositoryAccess | null> => admin);
  const service = createGitHubLiveOnboarding(drizzle({ query } as unknown as pg.Client), {
    getAccessToken, repository: { discoverConnections, verifyCurrentUserAccess },
  }, { requireProof });

  function existingAssociation() {
    state.install = true;
    state.repository = { active: true, epoch: 1, installationId: input.installationId };
    state.association = { ownerId: identity.ownerId, nodeId: identity.nodeId };
  }

  return { state, service, getAccessToken, discoverConnections, verifyCurrentUserAccess, statements, existingAssociation };
}

test("discloses Provider discovery only after checking the exact linked identity and rechecking the session", async () => {
  const { service, getAccessToken, discoverConnections, state } = controlledDatabase();
  expect(await service.list(actor)).toEqual({ status: "ready", installationUrl: discovery.installationUrl, candidates: discovery.candidates });
  expect(getAccessToken).toHaveBeenCalledWith(actor.userId);
  expect(discoverConnections).toHaveBeenCalledWith(accessToken);
  discoverConnections.mockResolvedValueOnce({ ...discovery, userId: 2345678 });
  expect(await service.list(actor)).toEqual({ status: "reauthorize" });

  discoverConnections.mockImplementationOnce(async () => {
    state.signedIn = false;
    return discovery;
  });
  expect(await service.list(actor)).toEqual({ status: "unavailable" });
});

test("refuses ambiguous and changed links, and surfaces token reauthorization without a fallback", async () => {
  const { service, getAccessToken, discoverConnections, state } = controlledDatabase();
  state.linked = [["linked-row", accountId], ["another-link", accountId]];
  expect(await service.list(actor)).toEqual({ status: "reauthorize" });
  expect(getAccessToken).not.toHaveBeenCalled();

  state.linked = [["linked-row", accountId]];
  getAccessToken.mockResolvedValueOnce({ status: "ready", accessToken, accountId: "3333333" });
  expect(await service.list(actor)).toEqual({ status: "reauthorize" });
  expect(discoverConnections).not.toHaveBeenCalled();
  discoverConnections.mockImplementationOnce(async () => {
    state.linked = [["replacement-row", accountId]];
    return discovery;
  });
  expect(await service.list(actor)).toEqual({ status: "reauthorize" });
  discoverConnections.mockRejectedValueOnce(new GitHubTransportError("unauthenticated", 401));
  expect(await service.list(actor)).toEqual({ status: "reauthorize" });
});

test("requires an exact current administrative grant for a new association and writes only provider identity facts", async () => {
  const { service, statements, verifyCurrentUserAccess } = controlledDatabase();
  for (const access of [readOnly, { ...admin, role: "write" }, { ...admin, canConfigure: false }, { ...admin, canWrite: false },
    { ...admin, userId: 1111 }, { ...admin, identity: { ...identity, installationId: 8888 } }] as const) {
    verifyCurrentUserAccess.mockResolvedValueOnce(access);
    expect(await service.connect(actor, input)).toEqual({ status: "denied" });
  }
  expect(statements.some(({ sql }) => sql.startsWith("insert into"))).toBe(false);
  expect(await service.connect(actor, input)).toEqual({ status: "connected", repositoryId: String(input.repositoryId) });
  expect(verifyCurrentUserAccess).toHaveBeenLastCalledWith(accessToken, input.installationId, input.repositoryId);
  const inserts = statements.filter(({ sql }) => sql.startsWith("insert into"));
  expect(inserts.map(({ parameters }) => parameters)).toEqual([
    [input.installationId], [input.repositoryId, input.installationId, `${identity.owner}/${identity.name}`, ""],
    [input.repositoryId, identity.ownerId, identity.nodeId], [actor.userId, input.repositoryId, "owner", accountId],
    [input.repositoryId, 1, "bootstrap", accountId, accountId, "owner"],
  ]);
  expect(statements.at(-1)?.sql).toBe("commit");
});

test("requires a matching GitHub session proof before any linked access and again at commit", async () => {
  const { service, state, getAccessToken, statements, verifyCurrentUserAccess } = controlledDatabase(true);
  expect(await service.list(actor)).toEqual({ status: "reauthorize" });
  expect(await service.connect(actor, input)).toEqual({ status: "reauthorize" });
  expect(getAccessToken).not.toHaveBeenCalled();
  state.proof = true;
  verifyCurrentUserAccess.mockImplementationOnce(async () => {
    state.proof = false;
    return admin;
  });
  expect(await service.connect(actor, input)).toEqual({ status: "reauthorize" });
  expect(statements.some(({ sql }) => sql.includes('"github_session_proof"') && sql.includes("for share"))).toBe(true);
  expect(statements.some(({ sql }) => sql.startsWith("insert into"))).toBe(false);
  state.proof = true;
  expect(await service.connect(actor, input)).toEqual({ status: "connected", repositoryId: String(input.repositoryId) });
});

test("denies enrollment and rejoining for all GitHub roles and checks the exact active association", async () => {
  const { service, state, statements, verifyCurrentUserAccess, existingAssociation } = controlledDatabase();
  existingAssociation();
  const viewer = { active: true, githubId: accountId, role: "viewer" };
  for (const access of [readOnly, { ...admin, role: "write", canConfigure: false }, admin] as const) {
    verifyCurrentUserAccess.mockResolvedValue(access);
    for (const member of [undefined, { ...viewer, active: false }, { ...viewer, githubId: null }, { ...viewer, githubId: "321" }]) {
      state.member = member;
      expect(await service.connect(actor, input)).toEqual({ status: "denied" });
    }
  }
  state.member = viewer;
  verifyCurrentUserAccess.mockResolvedValue(readOnly);
  state.install = false;
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  state.install = true;
  state.association = { ownerId: 12, nodeId: identity.nodeId };
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  existingAssociation();
  expect(await service.connect(actor, input)).toEqual({ status: "connected", repositoryId: String(input.repositoryId) });
  expect(statements.some(({ sql }) => sql.startsWith("insert into") || sql.startsWith("update"))).toBe(false);
});

test("only an existing verified administrator can bootstrap a legacy workspace without an owner or ownership history", async () => {
  const { service, state, statements, existingAssociation } = controlledDatabase();
  existingAssociation();
  state.repository = { active: true, installationId: input.installationId, epoch: 4 };
  state.member = { active: true, githubId: accountId, role: "viewer" };
  const connected = { status: "connected", repositoryId: String(input.repositoryId) };
  state.priorOwner = true;
  expect(await service.connect(actor, input)).toEqual(connected);
  state.priorOwner = false;
  state.bootstrapped = true;
  expect(await service.connect(actor, input)).toEqual(connected);
  const writes = () => statements.filter(({ sql }) => sql.startsWith("insert into") || sql.startsWith("update"));
  expect(writes()).toEqual([]);
  state.bootstrapped = false;
  expect(await service.connect(actor, input)).toEqual(connected);
  expect(writes()).toEqual([
    { sql: expect.stringContaining('update "repository_membership"'), parameters: ["owner", actor.userId, input.repositoryId] },
    { sql: expect.stringContaining('insert into "workspace_audit"'), parameters: [input.repositoryId, 4, "bootstrap", accountId, accountId, "owner"] },
  ]);
});

test("stale epochs and concurrent connections stop before writes", async () => {
  const { service, state, statements, verifyCurrentUserAccess, existingAssociation } = controlledDatabase();
  verifyCurrentUserAccess.mockImplementationOnce(async () => {
    existingAssociation();
    return admin;
  });
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  verifyCurrentUserAccess.mockImplementationOnce(async () => {
    state.repository = { active: true, epoch: 2, installationId: input.installationId };
    return admin;
  });
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  state.availableLease = false;
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  expect(statements.some(({ sql }) => sql.startsWith("insert into"))).toBe(false);
});

test("rolls back the whole bootstrap on node or owner conflicts and audit failures", async () => {
  const { service, state, statements } = controlledDatabase();
  state.insertAssociation = false;
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  expect(statements.at(-1)?.sql).toBe("rollback");
  state.insertAssociation = true;
  state.insertOwner = false;
  expect(await service.connect(actor, input)).toEqual({ status: "conflict" });
  expect(statements.at(-1)?.sql).toBe("rollback");
  state.insertOwner = true;
  state.insertAudit = false;
  expect(await service.connect(actor, input)).toEqual({ status: "unavailable" });
  expect(statements.at(-1)?.sql).toBe("rollback");
});
