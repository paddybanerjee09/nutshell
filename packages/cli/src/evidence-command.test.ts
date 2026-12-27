import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { runChangeCommand } from "./change-command.ts";
import { checkRecipe, loopbackOrigin } from "./evidence-browser.ts";
import { checkReference, imageType, matchEvidence } from "./evidence-cache.ts";
import { runEvidenceCommand } from "./evidence-command.ts";
import * as uploads from "./evidence-upload.ts";
import { runInitCommand } from "./init-command.ts";

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "nutshell-evidence-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "calendar");
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Nutshell fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", timeout: 10_000, windowsHide: true }).trim();
  const commit = () => {
    git("add", "-A");
    git("commit", "-m", "Record calendar layout");
  };
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  git("init", "-b", "main");
  git("remote", "add", "origin", "git@github.com:sample/calendar.git");
  runInitCommand(["--write", "--json"], cwd);
  writeFileSync(join(cwd, "calendar.css"), "main { display: grid; }");
  commit();
  const file = join(root, "frame.png");
  writeFileSync(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
  return { cwd, git, commit, file, output: () => JSON.parse(String(log.mock.lastCall?.[0])) };
}

const entity = "ent_nutshell_repository";
test("the exact hosted origin permits upload only and never becomes a capture target", async () => {
  onTestFinished(() => vi.unstubAllEnvs());
  const apex = "https://nutshelldev.com";
  for (const value of ["http://nutshelldev.com", "https://www.nutshelldev.com", apex + "/", apex + ":443",
    apex + "@example.org", apex + ".example.org", apex + "?q=1", apex + "#", apex + "\n"]) {
    vi.stubEnv("NUTSHELL_ORIGIN", value);
    expect(() => uploads.endpoint("123")).toThrow();
  }
  for (const value of [apex, "https://127.0.0.1:3443"]) {
    vi.stubEnv("NUTSHELL_ORIGIN", value);
    expect(uploads.endpoint("123").href).toBe(value + "/api/repos/123/evidence");
    expect(() => uploads.endpoint("../auth")).toThrow();
  }
  expect(() => checkRecipe({ target: apex, masks: [], excluded: [] }, "/")).toThrow();
});
const change = ["add", "--id", "chg_week", "--entity", entity, "--type", "added", "--summary", "Show each calendar week.",
  "--impact", "user_visible", "--rationale", "Make the next event easier to find.", "--technical-summary", "Render a seven-column grid.", "--json"];

test("only accepts literal loopback targets, clean routes, private references and declared image formats", () => {
  for (const target of ["https://example.invalid", "http://localhost:80", "http://127.0.0.1:8000/path", "http://127.0.0.1:8000/?token",
    "https://user@127.0.0.1:8000", "https://127.0.0.1:8080@invalid.example", "http://127.0.0.1:8080"]) {
    expect(() => loopbackOrigin(target, true)).toThrow();
  }
  const recipe = { target: "http://127.0.0.1:4173", masks: [".private"], excluded: ["/account"] };
  checkRecipe(recipe, "/calendar");
  for (const path of ["/account", "/Account/profile", "/login", "/api/auth/token", "/%61ccount", "/calendar/../account"]) {
    expect(() => checkRecipe(recipe, path)).toThrow();
  }
  for (const ref of ["../other", "local/file", "device:port", "A".repeat(65)]) expect(() => checkReference(ref)).toThrow();
  expect(() => imageType(Buffer.from("<html>"))).toThrow();
  expect(imageType(Buffer.from("ffd8ff", "hex"))).toBe("image/jpeg");
  expect(imageType(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
});

test("previews, retries a pending import, attaches its matching receipt and refuses dirty or stale reuse", async () => {
  const { cwd, commit, file, git, output } = scratch();
  const command = (...args: string[]) => runEvidenceCommand([...args, "--json"], cwd);
  const flags = ["import", "--entity", entity, "--repo", "sample/calendar", "--repo-id", "123", "--state", "week",
    "--route", "/scene/Calendar", "--viewport", "1x1", "--environment", "controlled", "--ref", "week", "--file", file];
  const send = vi.spyOn(uploads, "sendEvidence").mockRejectedValueOnce(new Error("Unreachable"))
    .mockImplementation(async job => ({ ...job.capture, agent_id: randomUUID(), kind: "screenshot",
      asset_id: "asset_" + randomUUID(), capture_ref: "capture_" + randomUUID(), sha256: job.digest }));
  onTestFinished(() => send.mockRestore());
  expect(await command(...flags, "--preview")).toBe(0);
  expect(existsSync(join(cwd, ".git/nutshell-evidence"))).toBe(false);
  expect(await command(...flags)).toBe(0);
  expect(git("status", "--porcelain")).toBe("");
  expect(await command(...flags)).toBe(1);
  expect(await command("upload", "--ref", "week")).toBe(1);
  expect(await command("status")).toBe(0);
  expect(output().jobs[0].status).toBe("failed");
  expect(await runChangeCommand([...change, "--evidence", "week"], cwd)).toBe(1);
  expect(await command("retry", "--ref", "week")).toBe(0);
  const receipt = output().evidence;
  expect(() => matchEvidence(send.mock.calls[0]![0].capture, { ...receipt, state: "other" })).toThrow();
  expect(await command("retry", "--ref", "week")).toBe(0);
  expect(output().reused).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await runChangeCommand([...change, "--nonvisual", "Server scheduling only.", "--preview"], cwd)).toBe(0);
  expect(output().change.nonvisual_reason).toBe("Server scheduling only.");
  expect(await runChangeCommand([...change, "--evidence", "week", "--preview"], cwd)).toBe(0);
  const record = join(cwd, ".nutshell/changes/chg_week.json");
  expect(existsSync(record)).toBe(false);
  expect(await runChangeCommand([...change, "--evidence", "week"], cwd)).toBe(0);
  expect(JSON.parse(readFileSync(record, "utf8")).evidence).toEqual([receipt]);
  writeFileSync(join(cwd, "calendar.css"), "main { display: flex; }");
  expect(await command("status")).toBe(0);
  expect(output().jobs[0].status).toBe("dirty");
  commit();
  expect(await command("status")).toBe(0);
  expect(output().jobs[0].status).toBe("stale");
  expect(await command("retry", "--ref", "week")).toBe(1);
  git("remote", "set-url", "origin", "https://github.com/sample/elsewhere.git");
  expect(await command("retry", "--ref", "week")).toBe(1);
  expect(output().message).toMatch(/origin/u);
  expect(send).toHaveBeenCalledTimes(2);
}, 90_000);
