import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { buildFixtureSetupTree } from "@nutshell/core/fixture-setup-tree";
import { expect, onTestFinished, test, vi } from "vitest";
import { runEntityCommand } from "./entity-command.ts";
import { inspectSource } from "./evidence-source.ts";
import { runMapCommand } from "./map-command.ts";
import { isMappingPath } from "./map-source.ts";

const memory = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const sensitive = "do-not-echo";
const week = ".nutshell/entities/week.json";
const setup = buildFixtureSetupTree(["src/features/calendar/load.ts", "src/app/week/page.tsx", "calendar.html", "reminders.js",
  "levels/Week.tscn", "levels/Agenda.unity", "private/example.js", "client-secret.ts", "vendor/library.js", "src/card.test.ts",
  "src/.env.js", "src/ghp_example.js", "src/credentials/admin.ts", "src/" + "nsa_" + "x".repeat(43) + ".ts"]
  .map(path => ({ path, body: sensitive })), { entityId: "planner", name: "Planner", description: sensitive });

function checkout() {
  const root = realpathSync.native(tmpdir());
  const cwd = mkdtempSync(join(root, "nutshell-survey-test-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => {
    log.mockRestore();
    const path = realpathSync.native(cwd);
    if (dirname(path) !== root || !basename(path).startsWith("nutshell-survey-test-")) throw new Error("Unexpected test path.");
    rmSync(path, { recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", ...args],
    { cwd, windowsHide: true, stdio: "pipe", timeout: 15_000 }).toString("utf8").trim();
  function write(path: string, body: string) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  function commit() {
    git("add", "--all");
    git("commit", "-m", "Record survey inputs");
    return git("rev-parse", "HEAD");
  }
  const output = () => {
    const raw = String(log.mock.lastCall?.[0]);
    expect(raw).not.toContain(sensitive);
    return JSON.parse(raw);
  };
  return { cwd, git, write, commit, log, output };
}

test("reports only safe tracked paths and declared mappings at one HEAD without reading edits into the result", { timeout: 45_000 }, async () => {
  const { cwd, git, write, commit, output } = checkout();
  git("init", "-b", "main");
  for (const { path, body } of setup) write(path, body);
  write(week, JSON.stringify({
    schema_version: 1, id: "week", kind: "screen", title: sensitive, summary: sensitive, lifecycle: "active",
    code_paths: ["calendar.html", "src/app/week/page.tsx"], memory_paths: [memory],
    relations: [{ type: "part_of", target: "planner" }], screen: { route_patterns: ["/week", "/login/" + sensitive] },
  }));
  write(".gitattributes", "calendar.html filter=survey\n");
  const head = commit();
  const index = readFileSync(join(cwd, ".git/index"));
  expect(await runMapCommand(["--preview", "--json"], cwd)).toBe(0);
  const first = output();
  expect(first).toMatchObject({
    scope: "agent-map", ok: true, preview: true, source: { kind: "git", head }, access: "partial", dirty: false,
    validation: { status: "valid", issueCodes: [] }, baseline: "unverified", remoteAccess: "unchecked",
  });
  expect(first.candidates).toEqual([
    { path: "calendar.html", type: "route", entityIds: ["week"] },
    { path: "src/app/week/page.tsx", type: "route", entityIds: ["planner", "week"] },
    { path: "levels/Agenda.unity", type: "scene", entityIds: [] },
    { path: "levels/Week.tscn", type: "scene", entityIds: [] },
    { path: "src/features/calendar/load.ts", type: "feature", entityIds: ["planner"] },
    { path: "reminders.js", type: "module", entityIds: [] },
  ]);
  expect(first.entities).toContainEqual({
    id: "week", kind: "screen", lifecycle: "active", routes: ["/week"], memoryPaths: [memory],
    relations: [{ type: "part_of", target: "planner" }], evidenceDeclarations: 0,
  });
  expect(first.notes).toContain(memory);
  expect(first.gaps).toEqual(expect.arrayContaining(["excluded-paths-or-labels", "unmapped-source", "multiple-matches"]));
  expect(readFileSync(join(cwd, ".git/index"))).toEqual(index);
  write(week, "pending metadata");
  expect(await runMapCommand(["--json"], cwd)).toBe(0);
  expect(output()).toEqual(first);

  git("config", "--local", "filter.survey.clean", "echo unsafe > unexpected-filter-run && cat");
  write("calendar.html", "uncommitted implementation");
  write("untracked.html", "also outside the survey");
  expect(await runMapCommand(["--json"], cwd)).toBe(0);
  expect(output()).toMatchObject({ dirty: true, candidates: first.candidates, gaps: expect.arrayContaining(["dirty-source"]) });
  expect(existsSync(join(cwd, "unexpected-filter-run"))).toBe(false);
});

test("maps literal route files in a clean checkout and retains capture provenance through the mapping commit", { timeout: 45_000 }, async () => {
  const { cwd, git, write, commit, output } = checkout();
  const routes = ["src/app/(studio)/[projectId]/page.tsx", "src/pages/[...slug].tsx", "src/app/[[...week]]/page.tsx"];
  git("init", "-b", "main");
  git("remote", "add", "origin", "https://github.com/example/studio.git");
  for (const { path, body } of setup) write(path, body);
  for (const path of [...routes, "src/app/(auth)/[token]/page.tsx"]) write(path, sensitive);
  commit();
  const initial = inspectSource(cwd);
  const options = ["add", "--id", "week", "--kind", "screen", "--title", "Weekly planner", "--summary", "Review tasks by week",
    "--memory", memory, ...routes.flatMap(path => ["--code", path]), "--json"];
  expect(await runEntityCommand(options, cwd)).toBe(0);
  expect(output().entity.code_paths).toEqual(routes);
  commit();
  expect(inspectSource(cwd)).toMatchObject({ source_digest: initial.source_digest, dirty: false });
  expect(await runMapCommand(["--json"], cwd)).toBe(0);
  const result = output();
  for (const path of routes) expect(result.candidates).toContainEqual({ type: "route", path, entityIds: ["planner", "week"] });
  expect(JSON.stringify(result)).not.toContain("[token]");
  write(routes[0]!, "updated source");
  commit();
  expect(inspectSource(cwd).source_digest).not.toBe(initial.source_digest);
});

test("reports absent or corrupt records and bounded omissions without claiming authoritative matches", { timeout: 45_000 }, async () => {
  const { cwd, git, write, commit, output } = checkout();
  git("init", "-b", "main");
  write("only.txt", sensitive);
  commit();
  expect(await runMapCommand(["--json"], cwd)).toBe(1);
  expect(output()).toMatchObject({ access: "partial", validation: { status: "setup-required" }, candidates: [],
    gaps: expect.arrayContaining(["no-reliable-candidates", "no-visual-candidates"]) });
  for (const { path, body } of setup) write(path, body);
  for (let i = 0; i < 32; i++) write("src/lib/" + i + ".js", sensitive);
  write(".nutshell/entities/" + sensitive + ".json", sensitive);
  commit();
  expect(await runMapCommand(["--json"], cwd)).toBe(1);
  expect(output()).toMatchObject({
    validation: { status: "invalid", issueCodes: ["record-json"] }, entities: [], notes: [],
    gaps: expect.arrayContaining(["output-limit", "snapshot-invalid"]),
  });
  expect(output().candidates).toHaveLength(29);
  expect(output().candidates[0]).toEqual({ type: "route", path: "calendar.html", entityIds: null });
});

test("rejects unsafe path labels, unavailable roots and write flags without echoing inputs", async () => {
  const { cwd, log, output } = checkout();
  for (const path of ["../owner.js", "src/.env.local", ".nutshell/config.json", "nutshell-vault/secrets.md", "src/private_key.ts",
    "src/(auth)/view.ts", "src/[...token]/page.tsx", "src/[[...login]]/page.tsx", "src/[env].ts", "src/[key].pem",
    "src/(vendor)/page.tsx", "src/(a && b)/file.ts", "src/[id*]/file.ts", "src/[...slug]/../hidden.ts",
    "key.pem", "auth/index.ts", "passwords.ts", "src/token.js", "src/a\n.ts", "src/$(command).js", "src/*.gd", "src/README.md.bak"]) {
    expect(isMappingPath(path)).toBe(false);
  }
  expect(await runMapCommand(["--help"], cwd)).toBe(0);
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining("read-only"));
  expect(await runMapCommand(["--json"], join(cwd, sensitive))).toBe(1);
  expect(output()).toMatchObject({ ok: false, access: "unavailable", dirty: null, source: { head: null }, candidates: [] });
  for (const flags of [["--write", sensitive], ["--json"], ["--preview", "--preview"]]) {
    expect(await runMapCommand([...flags, "--json"], cwd)).toBe(2);
    expect(output()).toMatchObject({ ok: false, scope: "agent-map" });
  }
});
