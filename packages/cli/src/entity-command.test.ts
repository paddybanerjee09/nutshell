import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { buildFixtureSetupTree } from "@nutshell/core/fixture-setup-tree";
import { expect, onTestFinished, test, vi } from "vitest";
import { runEntityCommand } from "./entity-command.ts";

const memory = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const target = ".nutshell/entities/week.json";
const flags = ["add", "--id", "week", "--kind", "screen", "--title", "Week view", "--summary", "Plan one week at a time.",
  "--memory", memory, "--code", "calendar.html", "--json"];

function checkout() {
  const parent = realpathSync.native(tmpdir());
  const cwd = mkdtempSync(join(parent, "nutshell-entity-test-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => {
    log.mockRestore();
    const path = realpathSync.native(cwd);
    if (dirname(path) !== parent || !basename(path).startsWith("nutshell-entity-test-")) throw new Error("Unexpected test path.");
    rmSync(path, { recursive: true });
  });
  const files = buildFixtureSetupTree([{ path: "calendar.html", body: "<main>Week</main>" },
    { path: "src/week.js", body: "export const days = 7;" }, { path: "secret.js", body: "// excluded" }],
  { name: "Planner", description: "Schedule team work", entityId: "planner" });
  for (const { path, body } of files) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd, windowsHide: true, stdio: "pipe" });
  git("init", "-b", "main");
  git("add", "--", "calendar.html", "src", "secret.js", "AGENTS.md", ".nutshell", "nutshell-vault", "SPEC.md", "README.md");
  git("commit", "-m", "Set up the test checkout");
  return { cwd, has: () => existsSync(join(cwd, target)), output: () => JSON.parse(String(log.mock.lastCall?.[0])) };
}

test("proposes exact tracked mappings with stable relations and leaves history unchanged on retry", { timeout: 45_000 }, async () => {
  const { cwd, has, output } = checkout();
  const options = [...flags, "--code", "src/week.js", "--route", "/week", "--relation", "part_of:planner"];
  expect(await runEntityCommand([...options, "--preview"], cwd)).toBe(0);
  expect(output()).toMatchObject({ status: "preview", preview: true, path: target });
  expect(has()).toBe(false);
  expect(await runEntityCommand(options, cwd)).toBe(0);
  const before = readFileSync(join(cwd, target), "utf8");
  expect(JSON.parse(before)).toMatchObject({ code_paths: ["calendar.html", "src/week.js"], memory_paths: [memory],
    relations: [{ type: "part_of", target: "planner" }], screen: { route_patterns: ["/week"] } });
  expect(await runEntityCommand(options, cwd)).toBe(0);
  expect(output().status).toBe("unchanged");
  expect(await runEntityCommand(flags, cwd)).toBe(1);
  expect(readFileSync(join(cwd, target), "utf8")).toBe(before);
  expect(readdirSync(join(cwd, ".nutshell/changes"))).toEqual(["chg_nutshell_setup.json"]);
});

test("rejects unobserved, sensitive and duplicate paths and malformed graph references", { timeout: 45_000 }, async () => {
  const { cwd, has, output } = checkout();
  for (const extra of [["--code", "calendar.html"], ["--code", "../other"], ["--code", "src/**"], ["--code", "secret.js"],
    ["--code", "missing.js"], ["--memory", "nutshell-vault/unknown.md"], ["--route", "/login?key=1"], ["--kind", "screen"],
    ["--relation", "part_of:none"], ["--relation", "part_of:week"], ["--relation", "refers_to:planner"]]) {
    expect(await runEntityCommand([...flags, ...extra], cwd)).toBe(1);
    expect(output().ok).toBe(false);
    expect(has()).toBe(false);
  }
});

test("refuses to claim dirty implementation bytes as the observed revision", { timeout: 45_000 }, async () => {
  const { cwd, has, output } = checkout();
  writeFileSync(join(cwd, "calendar.html"), "<main>Uncommitted</main>");
  expect(await runEntityCommand(flags, cwd)).toBe(1);
  expect(output().message).toMatch(/Commit source/);
  expect(has()).toBe(false);
});
