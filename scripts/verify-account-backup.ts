import { randomBytes } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { runAccountPostgresTool } from "./account-postgres.ts";

const source = "nutshell_account_review";
const port = "55441";
const client = ["-w", "-h", "127.0.0.1", "-p", port, "-U", "nutshell_review"];

function verificationCluster(directory: string) {
  const local = resolve(".local");
  const data = join(directory, "pgdata");
  const secret = join(directory, "postgres-password");
  if (dirname(directory) !== local || !/^verify-[\w-]+$/u.test(basename(directory)) ||
      ![local, directory, data].every(path => lstatSync(path).isDirectory()) || !lstatSync(secret).isFile()) {
    throw new Error("Backup verification requires a dedicated verification directory.");
  }
  const instance = /\bcluster_name=(nutshell_[a-f0-9]{32})\b/u.exec(readFileSync(join(data, "postmaster.opts"), "utf8"))?.[1];
  const runningPort = readFileSync(join(data, "postmaster.pid"), "utf8").split(/\r?\n/u)[3];
  const password = readFileSync(secret, "utf8").trim();
  if (!instance || runningPort !== port || !/^[A-Za-z0-9_-]{43}$/u.test(password)) {
    throw new Error("The account verification cluster is unavailable.");
  }

  const guard = `current_setting('cluster_name') = '${instance}'
    AND inet_server_addr() = '127.0.0.1'::inet AND inet_server_port() = 55441`;
  // Return only a boolean. The account identity and session data must stay in the private cluster.
  async function check(database: string, expected: string) {
    const query = `SELECT ${guard} AND ${expected}`;
    const result = await runAccountPostgresTool("psql", [...client, "-XAt", "-d", database, "-c", query], password);
    if (result !== "t") throw new Error("Unexpected account verification database state.");
  }
  return { check, password, guard };
}

// Insert unassigned records in one statement after the browser has created the
// real test items. Tied timestamps exercise the ID tie-breaker on both lists.
export async function populateWorkLists(directory: string) {
  const { guard, password } = verificationCluster(directory);
  const query = `WITH scope AS (
      SELECT r.id, r.connection_epoch, m.user_id
      FROM public.repository r JOIN public.repository_membership m ON m.repository_id = r.id
      WHERE ${guard} AND r.id = 8123 AND r.installation_id = 8484 AND r.name = 'review-org/review-project'
        AND r.active AND r.connection_epoch > 0 AND m.active AND m.github_id = '7102' AND m.role = 'manager'
        AND (SELECT count(*) = 2 FROM public.team_task WHERE repository_id = r.id AND connection_epoch = r.connection_epoch)
        AND (SELECT count(*) = 1 FROM public.team_note WHERE repository_id = r.id AND connection_epoch = r.connection_epoch)
      FOR SHARE OF r, m
    ), tasks AS (
      INSERT INTO public.team_task (id, repository_id, connection_epoch, creator_id, title)
      SELECT gen_random_uuid(), id, connection_epoch, user_id, 'Review layout ' || n
      FROM scope CROSS JOIN generate_series(1, 200) AS n RETURNING 1
    ), notes AS (
      INSERT INTO public.team_note (id, repository_id, connection_epoch, creator_id, title, content)
      SELECT gen_random_uuid(), id, connection_epoch, user_id, 'Layout draft ' || n,
        '{"schemaVersion":1,"doc":{"type":"doc","content":[{"type":"paragraph"}]}}'::jsonb
      FROM scope CROSS JOIN generate_series(1, 50) AS n RETURNING 1
    ) SELECT (SELECT count(*) FROM tasks) = 200 AND (SELECT count(*) FROM notes) = 50`;
  const result = await runAccountPostgresTool("psql", [...client, "-XAt", "-d", source, "-c", query], password);
  if (result !== "t") throw new Error("Expected the isolated connected work review.");
}

export async function verifyPushReceipt(directory: string, id: string, revision: string, status: "queued" | "published") {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(revision)) {
    throw new Error("Expected the controlled push delivery and revision.");
  }
  const progress = status === "queued" ? "status = 'queued' AND attempts = 0 AND processed_at IS NULL"
    : "status = 'published' AND attempts = 1 AND processed_at IS NOT NULL";
  const { check } = verificationCluster(directory);
  await check(source, `(SELECT count(*) = 1 AND bool_and(id = '${id}' AND source = 'webhook'
    AND installation_id = 8484 AND ref = 'refs/heads/main' AND failure_code IS NULL AND ${progress})
    FROM public.github_push_delivery WHERE repository_id = 8123 AND revision = '${revision}')`);
}

export async function verifyAccountBackup(directory: string, visual = false): Promise<void> {
  const { check, password } = verificationCluster(directory);
  const expected = visual ? `
      (SELECT count(*) = 4 AND bool_and(encode(sha256(bytes), 'hex') = evidence->>'sha256')
        FROM public.agent_image WHERE repository_id = 8123)
      AND (SELECT count(*) = 6 FROM public.github_accepted_change WHERE repository_id = 8123)
      AND (SELECT count(*) = 5 AND count(DISTINCT revision) = 5 AND count(*) FILTER (WHERE source = 'webhook') = 2
        AND count(*) FILTER (WHERE source = 'reconcile') = 3
        AND bool_and(status = 'published' AND processed_at IS NOT NULL)
        FROM public.github_push_delivery WHERE repository_id = 8123)
      AND EXISTS (SELECT 1 FROM public.github_index_state WHERE repository_id = 8123
        AND mapped_sources @> '[{"id":"calendar","gap":false}]'::jsonb)
      AND EXISTS (SELECT 1 FROM public.github_accepted_change WHERE repository_id = 8123
        AND id = 'february' AND preceding_gaps @> '["calendar"]'::jsonb)
      AND EXISTS (SELECT 1 FROM public.github_accepted_change c JOIN public.github_index_state s
        USING (repository_id, connection_epoch) WHERE c.repository_id = 8123 AND c.id = 'march'
        AND c.preceding_gaps = '[]'::jsonb AND c.source_revision = s.indexed_revision)
      AND (SELECT count(DISTINCT c.id) = 4 AND count(DISTINCT c.source_revision) = 4 FROM public.github_accepted_change c
        JOIN public.github_snapshot s ON s.repository_id = c.repository_id AND s.connection_epoch = c.connection_epoch
          AND s.revision = c.source_revision
        JOIN public.agent_image i ON c.repository_id = i.repository_id AND c.connection_epoch = i.connection_epoch
          AND c.payload->'evidence' @> jsonb_build_array(i.evidence)
        WHERE c.repository_id = 8123 AND c.id IN ('agenda','columns','february','march') AND c.source_digest = i.evidence->>'source_digest')
      AND (SELECT count(*) = 1 AND bool_and(role = 'owner') FROM public.repository_membership
        WHERE repository_id = 8123 AND active)
      AND (SELECT count(*) = 202 AND count(*) FILTER (WHERE t.title = 'Review the weekly calendar' AND t.status = 'blocked') = 1
        FROM public.team_task t JOIN public.repository r ON r.id = t.repository_id
        WHERE t.repository_id = 8123 AND t.connection_epoch = r.connection_epoch)
      AND (SELECT count(*) = 51 AND count(*) FILTER (WHERE n.title = 'Approved calendar handoff' AND n.version = 2) = 1
        FROM public.team_note n JOIN public.repository r ON r.id = n.repository_id
        WHERE n.repository_id = 8123 AND n.connection_epoch = r.connection_epoch)
      AND (SELECT count(*) = 1 AND bool_and(role = 'owner' AND github_id = '7103') FROM public.repository_membership
        WHERE repository_id = 8321 AND active)
      AND NOT EXISTS (SELECT FROM public.workspace_offer WHERE repository_id = 8321)
      AND (SELECT count(*) = 2 AND count(DISTINCT action) = 2 AND bool_and(actor_github_id = '7103')
        FROM public.workspace_audit WHERE repository_id = 8321 AND action IN ('disconnect','reconnect'))
      AND (SELECT count(*) = 1 AND bool_and(a.revoked_at IS NOT NULL AND a.connection_epoch < r.connection_epoch)
        FROM public.agent_credential a JOIN public.repository r ON r.id = a.repository_id WHERE r.id = 8321)
      AND (SELECT count(*) = 1 AND bool_and(i.connection_epoch < r.connection_epoch
          AND encode(sha256(i.bytes), 'hex') = i.evidence->>'sha256')
        FROM public.agent_image i JOIN public.repository r ON r.id = i.repository_id WHERE r.id = 8321)
      AND (SELECT count(*) = 1 AND bool_and(b.connection_epoch = r.connection_epoch AND b.last_sequence = 1)
        FROM public.chat_room b JOIN public.repository r ON r.id = b.repository_id WHERE r.id = 8123 AND b.kind = 'board')
      AND (SELECT count(*) = 2 AND count(*) FILTER (WHERE b.connection_epoch < r.connection_epoch AND b.last_sequence = 1) = 1
          AND count(*) FILTER (WHERE b.connection_epoch = r.connection_epoch AND b.last_sequence = 0) = 1
        FROM public.chat_room b JOIN public.repository r ON r.id = b.repository_id WHERE r.id = 8321 AND b.kind = 'board')
      AND (SELECT count(*) = 2 AND count(DISTINCT repository_id) = 2 AND bool_and(closed)
        FROM public.chat_room WHERE repository_id IN (8123,8321) AND kind = 'direct')
      AND (SELECT count(*) = 1 AND bool_and(closed) FROM public.chat_room
        WHERE repository_id = 8123 AND kind = 'group')
      AND NOT EXISTS (SELECT FROM public.chat_participant p JOIN public.chat_room r ON r.id = p.room_id WHERE r.closed)
      AND (SELECT count(*) = 6 AND count(m.body) = 6 FROM public.chat_message m
        JOIN public.chat_room r ON r.id = m.room_id WHERE r.repository_id = 8123)
      AND (SELECT count(*) = 2 AND count(m.body) = 2 AND count(DISTINCT c.kind) = 2
          AND bool_and(c.connection_epoch < r.connection_epoch) FROM public.chat_message m
        JOIN public.chat_room c ON c.id = m.room_id JOIN public.repository r ON r.id = c.repository_id WHERE r.id = 8321)` : `
      count(*) = 1 AND bool_and(email_verified AND email <> '')
      AND (SELECT count(*) = 1 AND count(*) FILTER (WHERE a.provider_id = 'credential'
          AND a.account_id = a.user_id AND length(a.password) > 64 AND a.access_token IS NULL
          AND a.refresh_token IS NULL AND a.id_token IS NULL) = 1
        FROM public.auth_account a JOIN public.auth_user u ON u.id = a.user_id)
      AND NOT EXISTS (SELECT FROM public.auth_session)
      AND NOT EXISTS (SELECT FROM public.repository)
      AND NOT EXISTS (SELECT FROM public.repository_membership)
      FROM public.auth_user`;
  await check(source, expected);
  const archive = join(mkdtempSync(join(directory, "backup-")), "account.dump");
  const restored = "nutshell_verify_restore_" + randomBytes(12).toString("hex");
  await runAccountPostgresTool("pg_dump", [...client, "-Fc", "-f", archive, "-d", source], password);
  await runAccountPostgresTool("createdb", [...client, "-T", "template0", restored], password);
  await runAccountPostgresTool("pg_restore", [...client, "--single-transaction", "--exit-on-error", "--no-owner",
    "--no-privileges", "-d", restored, archive], password);
  await check(restored, expected);
}
