import { createHmac } from "node:crypto";
import type { AccountCommand, AccountControls, AccountStatus } from "@nutshell/core/account-controls";
import { personalDownloadFormat, type DownloadPage } from "@nutshell/core/personal-download";
import { and, asc, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { hasGitHubProof } from "./github-session-proof.ts";
import { account, accountPreferences, githubRepositoryAssociation, membership, repository,
  session, user, workspaceAudit, workspaceOffer } from "./schema.ts";

type Actor = { userId: string; sessionId: string };
type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];
type SettingsAction = Exclude<AccountCommand, { action: "send-link" | "verify-email" }>;
const limit = 50;

export function sessionReference(secret: string, actor: Actor, id: string) {
  return createHmac("sha256", secret).update(JSON.stringify(["account-session", actor.userId, actor.sessionId, id])).digest("base64url");
}

export function workspaceReference(secret: string, scope: Actor & { repositoryId: number; connectionEpoch: number }) {
  return sessionReference(secret, scope, JSON.stringify(["workspace", scope.repositoryId, scope.connectionEpoch]));
}

// Another tab can rotate the session cookie while a settings dialog is open.
export function matchesAccountSession(secret: string, actor: Actor, reference: string | null) {
  return reference === sessionReference(secret, actor, actor.sessionId);
}

function browser(agent: string | null): "Browser" | "Chrome" | "Edge" | "Firefox" | "Safari" {
  if (!agent) return "Browser";
  if (/Edg(?:e|A|iOS)?\//u.test(agent)) return "Edge";
  if (/Firefox\/|FxiOS\//u.test(agent)) return "Firefox";
  if (/Chrome\/|CriOS\//u.test(agent)) return "Chrome";
  return agent.includes("Safari/") ? "Safari" : "Browser";
}

async function readActor(tx: Transaction, actor: Actor, write: boolean) {
  await tx.execute(sql`select set_config('statement_timeout','8s',true), set_config('lock_timeout','4s',true)`);
  const [person] = await tx.select({ name: user.name, email: user.email, verified: user.emailVerified,
    createdAt: user.createdAt, updatedAt: user.updatedAt }).from(user)
    .where(eq(user.id, actor.userId)).for(write ? "update" : "share");
  if (!person) return null;
  const [current] = await tx.select({ id: session.id }).from(session)
    .where(and(eq(session.id, actor.sessionId), eq(session.userId, actor.userId),
      gt(session.expiresAt, sql`clock_timestamp()`))).for("share");
  if (!current) return null;
  return { name: person.name, createdAt: person.createdAt.toISOString(), updatedAt: person.updatedAt.toISOString(),
    email: person.verified && !person.email.toLowerCase().endsWith("@github.nutshell.invalid")
    ? person.email : null };
}

function sessions(tx: Transaction, actor: Actor) {
  return tx.select({ id: session.id, createdAt: session.createdAt, expiresAt: session.expiresAt, agent: session.userAgent })
    .from(session).where(and(eq(session.userId, actor.userId), gt(session.expiresAt, sql`clock_timestamp()`)))
    .orderBy(desc(eq(session.id, actor.sessionId)), desc(session.createdAt), asc(session.id)).limit(limit + 1);
}

function teams(tx: Transaction, actor: Actor, githubId: string) {
  return tx.select({ repositoryId: repository.id, role: membership.role, connectionEpoch: repository.connectionEpoch })
    .from(membership).innerJoin(repository, eq(repository.id, membership.repositoryId))
    .innerJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
    .where(and(eq(membership.userId, actor.userId), eq(membership.githubId, githubId),
      eq(membership.active, true), eq(repository.active, true))).orderBy(asc(repository.id));
}

async function readProfile(tx: Transaction, actor: Actor, githubEnabled: boolean) {
  const person = await readActor(tx, actor, false);
  if (!person) return null;
  const [prefs] = await tx.select({ timeZone: accountPreferences.timeZone }).from(accountPreferences)
    .where(eq(accountPreferences.userId, actor.userId));
  const [link] = await tx.select({ githubId: account.accountId }).from(account)
    .where(and(eq(account.userId, actor.userId), eq(account.providerId, "github")));
  const githubId = link && githubEnabled && await hasGitHubProof(tx, actor, true) ? link.githubId : null;
  const rows = await sessions(tx, actor);
  if (rows[0]?.id !== actor.sessionId) return null;
  return { person, timeZone: prefs?.timeZone ?? "UTC", githubLinked: Boolean(link), githubId, rows };
}

type LoginRow = Awaited<ReturnType<typeof sessions>>[number];
function loginSummary(row: LoginRow, actor: Actor) {
  return { current: row.id === actor.sessionId, createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(), browser: browser(row.agent) };
}

// Test for an alternate sign-in method without reading the password hash or provider tokens.
async function otherMethods(tx: Transaction, actor: Actor, googleEnabled: boolean) {
  const rows = await tx.select({ provider: account.providerId,
    hasPassword: sql<boolean>`coalesce(${account.password} <> '', false)` })
    .from(account).where(and(eq(account.userId, actor.userId), inArray(account.providerId, ["credential", "google"])))
    .for("share");
  const passwordSet = rows.some(row => row.provider === "credential" && row.hasPassword);
  const googleLinked = rows.some(row => row.provider === "google");
  return { passwordSet, googleLinked, canSignIn: passwordSet || (googleEnabled && googleLinked) };
}

export async function readControls(db: NodePgDatabase, actor: Actor, secret: string, githubEnabled: boolean, googleEnabled = false) {
  return db.transaction<AccountControls | null>(async tx => {
    const profile = await readProfile(tx, actor, githubEnabled);
    if (!profile) return null;
    const { person, timeZone, githubLinked, githubId, rows } = profile;
    const { passwordSet, googleLinked, canSignIn } = await otherMethods(tx, actor, googleEnabled);
    const active = githubId ? await teams(tx, actor, githubId) : [];
    return {
      name: person.name, email: person.email, timeZone, passwordSet, googleLinked, linked: githubLinked, githubId, leaveCount: active.length,
      unlinkBlock: !githubLinked ? null : !githubId ? "sign-in" : !person.email ? "email"
        : active.some(team => team.role === "owner") ? "owner" : !canSignIn ? "method" : null,
      sessions: rows.slice(0, limit).map(row => ({
        ...loginSummary(row, actor), ref: sessionReference(secret, actor, row.id),
      })), truncated: rows.length > limit,
    };
  });
}

export async function readAccountDownload(db: NodePgDatabase, actor: Actor, githubEnabled: boolean): Promise<DownloadPage | null> {
  return db.transaction(async tx => {
    const profile = await readProfile(tx, actor, githubEnabled);
    if (!profile) return null;
    const { person, timeZone, githubLinked, githubId, rows } = profile;
    return {
      kind: "account" as const, format: personalDownloadFormat, exportedAt: new Date().toISOString(),
      records: [{ ...person, timeZone, githubLinked, githubId, sessionsTruncated: rows.length > limit,
        sessions: rows.slice(0, limit).map(row => loginSummary(row, actor)) }],
    };
  });
}

export async function changeControls(db: NodePgDatabase, actor: Actor, secret: string, command: SettingsAction, googleEnabled = false) {
  return db.transaction<AccountStatus>(async tx => {
    const person = await readActor(tx, actor, true);
    if (!person) return "denied";
    const others = and(eq(session.userId, actor.userId), ne(session.id, actor.sessionId));
    if (command.action === "profile") {
      await tx.update(user).set({ name: command.name, updatedAt: sql`clock_timestamp()` }).where(eq(user.id, actor.userId));
      await tx.insert(accountPreferences).values({ userId: actor.userId, timeZone: command.timeZone })
        .onConflictDoUpdate({ target: accountPreferences.userId, set: { timeZone: command.timeZone } });
      return "ok";
    }
    if (command.action === "revoke-session") {
      const target = (await sessions(tx, actor)).slice(0, limit).find(row =>
        row.id !== actor.sessionId && sessionReference(secret, actor, row.id) === command.ref);
      if (!target) return "denied";
      await tx.delete(session).where(and(others, eq(session.id, target.id)));
      return "ok";
    }
    if (command.action === "unlink") {
      if (!person.email || !await hasGitHubProof(tx, actor, true)) return "denied";
      const [link] = await tx.select({ id: account.id }).from(account).where(and(eq(account.userId, actor.userId),
        eq(account.providerId, "github"), eq(account.accountId, command.githubId))).for("update");
      if (!link || !(await otherMethods(tx, actor, googleEnabled)).canSignIn) return "denied";
      const active = await teams(tx, actor, command.githubId).for("update", { of: [membership, repository] });
      if (active.length !== command.leaveCount || active.some(row => row.role === "owner")) return "denied";
      if (active.length) {
        await tx.insert(workspaceAudit).values(active.map(team => ({ ...team, action: "remove" as const,
          actorGithubId: command.githubId, targetGithubId: command.githubId })));
        await tx.update(membership).set({ active: false }).where(and(eq(membership.userId, actor.userId),
          eq(membership.githubId, command.githubId), inArray(membership.repositoryId, active.map(team => team.repositoryId))));
      }
      await tx.delete(workspaceOffer).where(eq(workspaceOffer.githubId, command.githubId));
      // Deleting the exact local identity also removes its proof and invalidates delegated agent credentials.
      await tx.delete(account).where(eq(account.id, link.id));
    }
    await tx.delete(session).where(others);
    return "ok";
  });
}
