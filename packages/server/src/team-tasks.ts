import { randomUUID } from "node:crypto";
import type { RepositoryProjection } from "@nutshell/core/snapshot";
import { teamTaskIdSchema, teamTaskSearchSchema, type TeamTaskSearch } from "@nutshell/core/team-search";
import { canInWorkspace, type WorkspaceRole } from "@nutshell/core/workspace-access";
import { and, asc, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { fixturePolicyVersion, fixtureSchemaVersion } from "./fixture-sync.ts";
import {
  account, fixtureSnapshot, fixtureState, githubIndexState, githubSnapshot, membership, providerGrant, teamTask, teamTaskStatuses, user,
} from "./schema.ts";
import { withTeamAccess, type TeamScope } from "./team-access.ts";
import { containsText, teamPage } from "./team-page.ts";
import { recordTaskEvents } from "./task-events.ts";

export { teamTaskIdSchema, teamTaskStatuses };
export const teamTaskLimits = { title: 160, description: 4000, blocker: 1000, references: 32 } as const;
const maximumVersion = 2_147_483_647;
const listLimit = 200;

function taskText(limit: number) {
  return z.string().max(limit).refine((value) => value.isWellFormed() && !value.includes("\0"), "Use valid text without null characters.");
}

function uniqueRefs<Value extends string | number>(entry: z.ZodType<Value>) {
  return z.array(entry).max(teamTaskLimits.references).refine((values) => new Set(values).size === values.length, "List each reference once.");
}

const repositoryNumber = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const taskVersion = z.number().int().positive().max(maximumVersion);

export const createTeamTaskSchema = z.strictObject({
  title: taskText(teamTaskLimits.title).refine((title) => title.trim().length > 0, "Enter a task title."),
  description: taskText(teamTaskLimits.description).optional(),
  assigneeId: taskText(128).refine((id) => id.length > 0, "Choose an assignee.").nullable().optional(),
  deadline: z.iso.date().refine((value) => !value.startsWith("0000"), "Use a positive calendar year.").nullable().optional(),
  status: z.enum(teamTaskStatuses).optional(),
  blocker: taskText(teamTaskLimits.blocker).nullable().optional(),
  entityIds: uniqueRefs(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u)).optional(),
  issueNumbers: uniqueRefs(repositoryNumber).optional(),
  pullRequestNumbers: uniqueRefs(repositoryNumber).optional(),
});

export const updateTeamTaskSchema = z.strictObject({
  version: taskVersion,
  changes: createTeamTaskSchema.partial().refine((changes) => Object.values(changes).some((value) => value !== undefined), "Provide a task change."),
});
export const deleteTeamTaskSchema = z.strictObject({ version: taskVersion });

type StoredTeamTask = typeof teamTask.$inferSelect;
export type TeamTaskStatus = (typeof teamTaskStatuses)[number];
export type CreateTeamTaskInput = z.infer<typeof createTeamTaskSchema>;
export type UpdateTeamTaskInput = z.infer<typeof updateTeamTaskSchema>;
export type DeleteTeamTaskInput = z.infer<typeof deleteTeamTaskSchema>;
export type TeamTask = Omit<StoredTeamTask, "repositoryId" | "connectionEpoch" | "scheduleVersion" | "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };
export type TeamTaskMember = { id: string; name: string; role?: WorkspaceRole };
export type TeamTaskEntity = { id: string; title: string; kind: string };
export type TeamTaskList = {
  status: "ready";
  tasks: TeamTask[];
  members: TeamTaskMember[];
  viewerId: string;
  canManage: boolean;
  workspaceRole?: WorkspaceRole;
  sessionRef?: string;
  entities: TeamTaskEntity[];
  sourceRevision: string | null;
  truncated: boolean;
  nextCursor?: string;
};
export type TeamTaskConflict = {
  status: "conflict";
  reason: "version";
  task: TeamTask;
  attempted: UpdateTeamTaskInput | DeleteTeamTaskInput;
};

type ErrorResult = { status: "unavailable" | "forbidden" | "invalid"; message: string };
type CreateResult = { status: "created"; task: TeamTask } | ErrorResult;
type UpdateResult = { status: "updated"; task: TeamTask } | TeamTaskConflict | ErrorResult;
type DeleteResult = { status: "deleted"; id: string } | TeamTaskConflict | ErrorResult;
type MutableTask = Pick<StoredTeamTask, "title" | "description" | "assigneeId" | "deadline" | "status" | "blocker" | "entityIds" | "issueNumbers" | "pullRequestNumbers">;

function reject(status: ErrorResult["status"], message: string): ErrorResult {
  return { status, message };
}

const unavailableRepository = () => reject("unavailable", "This repository is unavailable.");
const unavailableTask = () => reject("unavailable", "This task is unavailable.");
const invalidAssignee = () => reject("invalid", "Choose an active member with current access to this repository.");

function invalidInput(error: z.ZodError) {
  const issue = error.issues[0];
  const field = issue?.path.join(".");
  return reject("invalid", issue ? `${field ? field + ": " : ""}${issue.message}` : "Provide valid task fields.");
}

function serializeTask({ id, title, description, creatorId, assigneeId, deadline, status, blocker, entityIds, issueNumbers, pullRequestNumbers,
  version, createdAt, updatedAt }: StoredTeamTask): TeamTask {
  return { id, title, description, creatorId, assigneeId, deadline, status, blocker, entityIds, issueNumbers, pullRequestNumbers,
    version, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function conflict(task: StoredTeamTask, attempted: TeamTaskConflict["attempted"]): TeamTaskConflict {
  return { status: "conflict", reason: "version", task: serializeTask(task), attempted };
}

function scopeFilter(scope: TeamScope, taskId?: string) {
  return and(eq(teamTask.repositoryId, scope.repositoryId), eq(teamTask.connectionEpoch, scope.connectionEpoch),
    taskId ? eq(teamTask.id, taskId) : undefined);
}

function fixtureMembers(scope: TeamScope, memberId?: string) {
  return scope.tx.select({ id: user.id, name: user.name }).from(membership)
    .innerJoin(providerGrant, and(eq(providerGrant.repositoryId, membership.repositoryId), eq(providerGrant.userId, membership.userId), eq(providerGrant.canRead, true)))
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.repositoryId, scope.repositoryId), eq(membership.active, true), memberId ? eq(membership.userId, memberId) : undefined));
}

function workspaceMembers(scope: TeamScope, targetId?: string) {
  return scope.tx.select({ id: membership.userId, name: sql<string>`'GitHub user ' || ${account.accountId}`, role: membership.role })
    .from(membership).innerJoin(account, and(eq(account.userId, membership.userId), eq(account.providerId, "github"),
      eq(account.accountId, membership.githubId)))
    .where(and(eq(membership.repositoryId, scope.repositoryId), eq(membership.active, true),
      targetId ? and(eq(membership.userId, targetId), ne(membership.role, "viewer")) : undefined));
}

async function assignmentError(scope: TeamScope, assigneeId: string | null, task?: StoredTeamTask) {
  const forbidden = () => reject("forbidden", "You do not have permission to make this assignment.");
  const self = assigneeId === scope.userId;
  if (!scope.role) {
    if (assigneeId === null) return invalidAssignee();
    if (self || assigneeId === task?.assigneeId) return;
    if (!scope.canWrite) return forbidden();
    const [member] = await fixtureMembers(scope, assigneeId).limit(1).for("share", { of: [membership, providerGrant] });
    return member ? undefined : invalidAssignee();
  }
  const unassigned = task?.assigneeId == null;
  if (assigneeId === null) return unassigned || scope.canWrite ? undefined : forbidden();
  let targetRole = scope.role;
  if (!self) {
    if (!scope.canWrite) return forbidden();
    if (scope.verifiedTarget !== assigneeId) return invalidAssignee();
    const [member] = await workspaceMembers(scope, assigneeId).limit(1).for("share", { of: [membership, account] });
    if (!member) return invalidAssignee();
    targetRole = member.role;
  }
  if (!canInWorkspace(scope.role, unassigned ? "assign-task" : "reassign-task", {
    own: !task || task.creatorId === scope.userId, unassigned, assigningSelf: self, targetRole,
  })) return forbidden();
}

function workspaceEntities(scope: TeamScope) {
  return scope.tx.select({
    revision: githubSnapshot.revision,
    entities: sql<RepositoryProjection["entities"]>`${githubSnapshot.projection} -> 'entities'`,
  }).from(githubIndexState).innerJoin(githubSnapshot, and(
    eq(githubSnapshot.repositoryId, githubIndexState.repositoryId), eq(githubSnapshot.connectionEpoch, githubIndexState.connectionEpoch),
    eq(githubSnapshot.revision, githubIndexState.indexedRevision), eq(githubSnapshot.schemaVersion, githubIndexState.indexedSchemaVersion),
    eq(githubSnapshot.policyVersion, githubIndexState.indexedPolicyVersion),
  )).where(and(eq(githubIndexState.repositoryId, scope.repositoryId), eq(githubIndexState.connectionEpoch, scope.connectionEpoch)));
}

function fixtureEntities(scope: TeamScope) {
  return scope.tx.select({
    revision: fixtureSnapshot.revision,
    entities: sql<RepositoryProjection["entities"]>`${fixtureSnapshot.projection} -> 'entities'`,
  }).from(fixtureState).innerJoin(fixtureSnapshot, and(
    eq(fixtureSnapshot.repositoryId, fixtureState.repositoryId), eq(fixtureSnapshot.revision, fixtureState.indexedRevision),
    eq(fixtureSnapshot.schemaVersion, fixtureState.indexedSchemaVersion), eq(fixtureSnapshot.policyVersion, fixtureState.indexedPolicyVersion),
    eq(fixtureSnapshot.schemaVersion, fixtureSchemaVersion), eq(fixtureSnapshot.policyVersion, fixturePolicyVersion),
  )).where(and(eq(fixtureState.repositoryId, scope.repositoryId), eq(fixtureState.indexedEpoch, scope.epoch)));
}

async function readPublishedEntities(scope: TeamScope) {
  const [snapshot] = await (scope.role ? workspaceEntities(scope) : fixtureEntities(scope));
  return {
    sourceRevision: snapshot?.revision ?? null,
    entities: snapshot?.entities.map(({ id, title, kind }): TeamTaskEntity => ({ id, title, kind })) ?? [],
  };
}

async function validateLinks(scope: TeamScope, entityIds: string[]) {
  if (entityIds.length === 0) return true;
  const { entities } = await readPublishedEntities(scope);
  const eligible = new Set(entities.map(({ id }) => id));
  return entityIds.every((id) => eligible.has(id));
}

function inputFields(input: CreateTeamTaskInput, viewerId: string): MutableTask {
  return {
    title: input.title.trim(), description: input.description ?? "", assigneeId: input.assigneeId === undefined ? viewerId : input.assigneeId,
    deadline: input.deadline ?? null, status: input.status ?? "todo", blocker: input.blocker?.trim() || null,
    entityIds: input.entityIds ?? [], issueNumbers: input.issueNumbers ?? [], pullRequestNumbers: input.pullRequestNumbers ?? [],
  };
}

function blockerError({ status, blocker }: MutableTask) {
  if (status === "blocked" && !blocker) return reject("invalid", "Enter a reason when marking a task blocked.");
  if (status !== "blocked" && blocker) return reject("invalid", "A blocker applies to a blocked task.");
}

export async function listTeamTasks(headers: Headers, repositoryId: string, focusTaskId?: string): Promise<TeamTaskList | ErrorResult> {
  if (focusTaskId !== undefined && !teamTaskIdSchema.safeParse(focusTaskId).success) return reject("invalid", "Use a valid task ID.");
  return readTasks(headers, repositoryId, { focusTaskId }, false);
}

export async function searchTeamTasks(headers: Headers, repositoryId: string, input: unknown): Promise<TeamTaskList | ErrorResult> {
  const parsed = teamTaskSearchSchema.safeParse(input);
  if (!parsed.success) return reject("invalid", "Check the task search and filters.");
  return readTasks(headers, repositoryId, parsed.data, true);
}

function taskFilters({ q, status, assignee, deadline, today }: TeamTaskSearch) {
  const date = teamTask.deadline;
  return and(
    q ? or(containsText(teamTask.title, q), containsText(teamTask.description, q), containsText(teamTask.blocker, q)) : undefined,
    status ? eq(teamTask.status, status) : undefined,
    assignee === "unassigned" ? isNull(teamTask.assigneeId) : assignee ? eq(teamTask.assigneeId, assignee) : undefined,
    deadline === "none" ? isNull(date) : undefined,
    deadline === "today" && today ? eq(date, today) : undefined,
    deadline === "overdue" && today ? and(lt(date, today), ne(teamTask.status, "done")) : undefined,
    deadline === "upcoming" && today ? and(gt(date, today), ne(teamTask.status, "done")) : undefined,
  );
}

async function readTasks(headers: Headers, repositoryId: string, query: TeamTaskSearch, sessionBound: boolean) {
  return await withTeamAccess<TeamTaskList | ErrorResult>(headers, repositoryId, async (scope) => {
    if (scope.role && !canInWorkspace(scope.role, "read-shared")) return unavailableRepository();
    const page = await teamPage(scope, teamTask, query, listLimit);
    if (!page) return reject("invalid", "The task list changed. Refresh tasks and try again.");
    const { focusTaskId, cursor } = query;
    // Fetch a deep link separately so the normal page can use the scope index
    // instead of sorting the whole connection to move one row to the front.
    const pin = focusTaskId && !cursor ? await scope.tx.select().from(teamTask).where(scopeFilter(scope, focusTaskId)) : [];
    const rows = await scope.tx.select().from(teamTask).where(and(scopeFilter(scope), taskFilters(query), page.after,
      focusTaskId ? ne(teamTask.id, focusTaskId) : undefined)).orderBy(...page.order).limit(listLimit + 1 - pin.length);
    rows.unshift(...pin);
    const members = scope.role ? await workspaceMembers(scope).orderBy(asc(membership.githubId))
      : await fixtureMembers(scope).orderBy(asc(user.name), asc(user.id));
    const entities = await readPublishedEntities(scope);
    return { status: "ready", tasks: rows.slice(0, listLimit).map(serializeTask), members, viewerId: scope.userId,
      canManage: scope.canWrite, ...(scope.role && { workspaceRole: scope.role, sessionRef: scope.sessionRef }),
      ...page.metadata(rows), ...entities };
  }, undefined, sessionBound ? "write" : "read") ?? unavailableRepository();
}

export async function createTeamTask(headers: Headers, repositoryId: string, input: unknown): Promise<CreateResult> {
  const parsed = createTeamTaskSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  return await withTeamAccess<CreateResult>(headers, repositoryId, async (scope) => {
    if (scope.role && !canInWorkspace(scope.role, "create-task")) return reject("forbidden", "You cannot create team tasks.");
    const fields = inputFields(parsed.data, scope.userId);
    if (scope.role && fields.status !== "todo" &&
        !canInWorkspace(scope.role, "update-status", { assignedToSelf: fields.assigneeId === scope.userId })) {
      return reject("forbidden", "You cannot set the status for this task.");
    }
    const invalid = blockerError(fields);
    if (invalid) return invalid;
    const denied = await assignmentError(scope, fields.assigneeId);
    if (denied) return denied;
    if (!await validateLinks(scope, fields.entityIds)) return reject("invalid", "Link entities from this repository's indexed source.");

    const [created] = await scope.tx.insert(teamTask).values({
      ...fields, id: randomUUID(), repositoryId: scope.repositoryId, connectionEpoch: scope.connectionEpoch, creatorId: scope.userId,
    }).returning();
    if (!created) throw new Error("The team task could not be stored.");
    if (scope.role) await recordTaskEvents(scope.tx, scope.userId, null, created);
    return { status: "created", task: serializeTask(created) };
  }, parsed.data.assigneeId) ?? unavailableRepository();
}

export async function updateTeamTask(headers: Headers, repositoryId: string, taskId: string, input: unknown): Promise<UpdateResult> {
  if (!teamTaskIdSchema.safeParse(taskId).success) return reject("invalid", "Use a valid task ID.");
  const parsed = updateTeamTaskSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  const { version, changes } = parsed.data;
  return await withTeamAccess<UpdateResult>(headers, repositoryId, async (scope) => {
    const { tx } = scope;
    const filter = scopeFilter(scope, taskId);
    const [task] = await tx.select().from(teamTask).where(filter).for("update");
    if (!task) return unavailableTask();
    const own = task.creatorId === scope.userId;
    const assignedToSelf = task.assigneeId === scope.userId;
    const canEdit = scope.role ? canInWorkspace(scope.role, "edit-task", { own }) : scope.canWrite || own;
    // Status authority must already exist on the locked record before a self-assignment.
    const canUpdateStatus = scope.role ? canInWorkspace(scope.role, "update-status", { assignedToSelf }) : canEdit || assignedToSelf;
    if (Object.keys(changes).some(field => (field === "status" || field === "blocker") ? !canUpdateStatus : !canEdit)) {
      return reject("forbidden", "You do not have permission to update these task fields.");
    }
    if (changes.assigneeId !== undefined && changes.assigneeId !== task.assigneeId) {
      const denied = await assignmentError(scope, changes.assigneeId, task);
      if (denied) return denied;
    }
    if (task.version !== version) return conflict(task, parsed.data);
    if (task.version === maximumVersion) return reject("invalid", "This task reached the revision limit.");

    const status = changes.status ?? task.status;
    const blocker = changes.blocker === undefined ? (status === "blocked" ? task.blocker : null) : changes.blocker;
    const fields = inputFields({
      title: changes.title ?? task.title, description: changes.description ?? task.description,
      assigneeId: changes.assigneeId === undefined ? task.assigneeId : changes.assigneeId,
      deadline: changes.deadline === undefined ? task.deadline : changes.deadline,
      status, blocker, entityIds: changes.entityIds ?? task.entityIds, issueNumbers: changes.issueNumbers ?? task.issueNumbers,
      pullRequestNumbers: changes.pullRequestNumbers ?? task.pullRequestNumbers,
    }, scope.userId);
    const invalid = blockerError(fields);
    if (invalid) return invalid;
    const addedEntities = fields.entityIds.filter((id) => !task.entityIds.includes(id));
    if (!await validateLinks(scope, addedEntities)) return reject("invalid", "Link entities from this repository's indexed source.");

    const [updated] = await tx.update(teamTask).set({ ...fields, version: version + 1, updatedAt: sql`clock_timestamp()` })
      .where(and(filter, eq(teamTask.version, version))).returning();
    if (!updated) throw new Error("The locked team task changed during its update.");
    if (scope.role) await recordTaskEvents(tx, scope.userId, task, updated);
    return { status: "updated", task: serializeTask(updated) };
  }, changes.assigneeId) ?? unavailableRepository();
}

export async function deleteTeamTask(headers: Headers, repositoryId: string, taskId: string, input: unknown): Promise<DeleteResult> {
  if (!teamTaskIdSchema.safeParse(taskId).success) return reject("invalid", "Use a valid task ID.");
  const parsed = deleteTeamTaskSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  return await withTeamAccess<DeleteResult>(headers, repositoryId, async (scope) => {
    const { tx } = scope;
    const filter = scopeFilter(scope, taskId);
    const [task] = await tx.select().from(teamTask).where(filter).for("update");
    if (!task) return unavailableTask();
    const own = task.creatorId === scope.userId;
    const canDelete = scope.role ? canInWorkspace(scope.role, "delete-task", { own, unassigned: task.assigneeId === null })
      : scope.canWrite || own;
    if (!canDelete) return reject("forbidden", "You do not have permission to delete this task.");
    if (task.version !== parsed.data.version) return conflict(task, parsed.data);

    const [deleted] = await tx.delete(teamTask).where(and(filter, eq(teamTask.version, parsed.data.version))).returning({ id: teamTask.id });
    if (!deleted) throw new Error("The locked team task changed during its deletion.");
    if (scope.role) await recordTaskEvents(tx, scope.userId, task, null);
    return { status: "deleted", id: deleted.id };
  }) ?? unavailableRepository();
}
