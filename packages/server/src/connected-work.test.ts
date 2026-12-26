import { randomInt, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { expect, test } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import { installation, membership, repository, teamTask, user } from "./schema.ts";
import { migrateAndSeed } from "./setup.ts";

test.skipIf(process.env.NUTSHELL_VERIFY !== "1")("losing assignment eligibility releases only open work in the current connection", async () => {
  const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
  await migrateAndSeed(connectionString);
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query("BEGIN");
    const db = drizzle(client);
    const id = randomInt(10_000_000, 100_000_000);
    const creatorId = randomUUID();
    await db.insert(user).values({ id: creatorId, name: "Test", email: creatorId + "@example.test" });
    await db.insert(installation).values({ id });
    await db.insert(repository).values({ id, installationId: id, name: "test/tasks", description: "", connectionEpoch: 2 });
    await db.insert(membership).values({ userId: creatorId, repositoryId: id, githubId: String(id), role: "manager" });
    const task = { repositoryId: id, title: "Schedule", assigneeId: creatorId, creatorId, deadline: "2028-02-29",
      status: "blocked" as const, blocker: "Needs a review", entityIds: ["calendar"] };
    const [active] = await db.insert(teamTask).values({ ...task, id: randomUUID(), connectionEpoch: 2 }).returning();
    await db.insert(teamTask).values([
      { ...task, id: randomUUID(), connectionEpoch: 2, status: "done", blocker: null },
      { ...task, id: randomUUID(), connectionEpoch: 1 },
      { ...task, id: randomUUID() },
    ]);
    const role = (name: string) => client.query("UPDATE repository_membership SET role=$1 WHERE repository_id=$2", [name, id]);
    const rows = async () => (await client.query("SELECT * FROM team_task WHERE repository_id=$1", [id])).rows;
    await role("member");
    expect((await rows()).map(row => row.version)).toEqual([1, 1, 1, 1]);
    await role("viewer");
    const changed = await rows();
    expect(changed.filter(row => !row.assignee_id)).toMatchObject([{ id: active!.id, version: 2, status: "blocked",
      blocker: task.blocker, entity_ids: task.entityIds, creator_id: creatorId }]);
    expect(changed.filter(row => row.assignee_id === creatorId && row.version === 1)).toHaveLength(3);
    await role("member");
    expect((await rows()).find(row => row.id === active!.id).assignee_id).toBeNull();
    await client.query("UPDATE team_task SET assignee_id=$1 WHERE id=$2", [creatorId, active!.id]);
    await client.query("DELETE FROM repository_membership WHERE repository_id=$1", [id]);
    expect((await rows()).find(row => row.id === active!.id)).toMatchObject({ assignee_id: null, version: 3 });
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
}, 30_000);
