import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { VisualHistory, VisualReview } from "../packages/core/src/visual-history.ts";
import type { Page } from "playwright";
import { publishControlledTree } from "./controlled-tree.ts";
import { verifyPushReceipt } from "./verify-account-backup.ts";
import { checkWidth } from "./verify-account-review.ts";
import { replay, type VisualOptions } from "./verify-recovery.ts";

const execute = promisify(execFile);
const origin = "https://127.0.0.1:3443";
const api = origin + "/api/repos/8123";
const repo = origin + "/app/repos/8123";
const name = "review-org/review-project";
const note = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const button = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true, disabled: false });

function calendar(grid: boolean) {
  return '<!doctype html><html lang="en"><title>Calendar</title><style>' +
    'body{background:#fff9ef;color:#253d36;font:18px Arial;margin:44px}h1{font:42px Georgia}main{display:grid;gap:16px;' +
    (grid ? 'grid-template-columns:repeat(3,1fr)' : '') + '}article{border:1px solid #8eaca1;border-top:5px solid #387963;' +
    'padding:20px;background:white;border-radius:8px}strong{display:block;margin-bottom:12px}</style>' +
    '<h1>December 2026</h1><main><article><strong>Mon 21</strong>Sketches</article>' +
    '<article><strong>Tue 22</strong>Layout review</article><article><strong>Wed 23</strong>Playtest</article></main>' +
    '<p data-nutshell-mask>Controlled content for masking</p></html>';
}

export async function verifyVisualHistory(owner: Page, reader: Page,
  { directory, webhookKey, workOnly, restartSync }: VisualOptions, stage: (name: string) => void) {
  const cli = process.env.NUTSHELL_VERIFY_CLI;
  if (!cli || !isAbsolute(cli)) throw new Error("An installed CLI path is required.");
  const cwd = join(directory, "calendar");
  mkdirSync(cwd, { mode: 0o700 });
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LANG|PLAYWRIGHT_BROWSERS_PATH)$/iu.test(key)));
  const options = { cwd, windowsHide: true, timeout: 90_000, env: environment };
  const git = async (...args: string[]) => (await execute("git", args, options)).stdout.trim();
  const commit = async (message: string, ...files: string[]) => {
    await git("add", "--", ...files);
    await git("diff", "--cached", "--check");
    await git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const run = async (args: string[], token?: string) => {
    const env = { ...environment, NUTSHELL_ORIGIN: origin, NODE_EXTRA_CA_CERTS: join(directory, "cert.pem"),
      ...(token ? { NUTSHELL_AGENT_TOKEN: token } : {}) };
    const { stdout } = await execute(process.execPath, [cli, ...args, "--json"], { ...options, env });
    return JSON.parse(stdout);
  };
  const write = (file: string, content: string) => writeFileSync(join(cwd, file), content);
  const history = async (query = ""): Promise<VisualHistory> => {
    const response = await reader.request.get(api + "/history" + query);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const refs: string[] = [];
  const publish = async (mode: "manual" | "restart" | "push") => {
    const prior = mode === "restart" ? await history("?entity=calendar") : null;
    const revision = publishControlledTree(directory, cwd);
    let receipt: string | undefined;
    if (mode === "manual") {
      const inbox = await owner.request.get(api + "/notifications");
      assert.equal(inbox.status(), 200);
      const headers = { origin, "x-nutshell-session": (await inbox.json()).sessionRef };
      const result = await owner.request.post(api + "/github-index", { headers });
      assert.equal((await result.json()).status, "queued");
    } else {
      const push = () => replay(owner, webhookKey, "push", {
        ref: "refs/heads/main", after: revision, installation: { id: 8484 },
        repository: { id: 8123, node_id: "R_reviewProject", owner: { id: 8111 }, default_branch: "main" },
      });
      if (prior) {
        assert.equal(prior.status, "current");
        assert.deepEqual(prior.entries.map(event => event.id), ["agenda"]);
        stage("stop sync for a signed calendar delivery");
        await restartSync(async () => {
          stage("persist and deduplicate the queued push without the sync worker");
          receipt = await push();
          await verifyPushReceipt(directory, receipt, revision, "queued");
          stage("keep only the previous calendar visible while the worker is stopped");
          const stale = await history("?entity=calendar");
          assert.equal(stale.status, "stale");
          assert.equal(stale.revision, prior.revision);
          assert.deepEqual(stale.entries, prior.entries);
          const image = stale.entries[0]?.visuals[0]?.evidence;
          assert.ok(image && "sha256" in image && image.asset_id === refs[0]);
          const response = await reader.request.get(api + "/evidence/" + image.asset_id, { maxRedirects: 0 });
          assert.equal(response.status(), 200);
          assert.equal(createHash("sha256").update(await response.body()).digest("hex"), image.sha256);
          assert.equal((await reader.request.get(api + "/evidence/" + refs[1], { maxRedirects: 0 })).status(), 404);
          stage("restart sync and publish the previously queued calendar revision");
        });
        assert.ok(receipt);
      } else {
        await push();
      }
    }
    for (let i = 0; i < 40; i++) {
      const result = await reader.request.get(api + "/snapshot");
      const snapshot = await result.json();
      if (snapshot.status === "invalid") throw new Error("Invalid test projection.");
      if (snapshot.revision === revision && snapshot.status === "current") {
        if (receipt) await verifyPushReceipt(directory, receipt, revision, "published");
        return revision;
      }
      await delay(700);
    }
    throw new Error("Worker did not publish the test revision.");
  };

  stage("installed CLI initialization");
  await git("init", "-b", "main");
  await git("remote", "add", "origin", "https://github.com/" + name + ".git");
  write("calendar.html", calendar(false));
  write("reminders.js", "export const reminderHours = 4;\n");
  await commit("Existing agenda and reminder service", "calendar.html", "reminders.js");
  await run(["init", "--write"]);
  const setup = await commit("Initialize the calendar test workspace", "AGENTS.md", "SPEC.md", "README.md", ".nutshell", "nutshell-vault");
  stage("survey existing implementation and map verified sources");
  const survey = await run(["map", "--preview"]);
  assert.equal(survey.source.head, setup);
  assert.equal(survey.dirty, false);
  assert.equal(survey.validation.status, "valid");
  assert.ok(survey.candidates.some((row: { path: string; type: string }) => row.path === "calendar.html" && row.type === "route"));
  assert.ok(survey.candidates.some((row: { path: string }) => row.path === "reminders.js"));
  assert.equal(await git("status", "--porcelain"), "");
  const add = ["entity", "add", "--memory", note];
  const screen = [...add, "--id", "calendar", "--kind", "screen", "--title", "Calendar", "--code", "calendar.html",
    "--summary", "Weekly planning for the studio.", "--route", "/calendar", "--relation", "part_of:ent_nutshell_repository"];
  assert.equal((await run([...screen, "--preview"])).status, "preview");
  assert.equal(await git("status", "--porcelain"), "");
  assert.equal((await run(screen)).status, "created");
  assert.equal((await run(screen)).status, "unchanged");
  await run([...add, "--id", "reminders", "--kind", "service", "--title", "Reminders", "--code", "reminders.js",
    "--summary", "Schedule reminders.", "--relation", "part_of:ent_nutshell_repository"]);
  const base = await commit("Map existing screens and services without backdating changes", ".nutshell/entities");
  const mapped = await run(["map"]);
  assert.ok(mapped.candidates.find((row: { path: string }) => row.path === "calendar.html").entityIds.includes("calendar"));
  assert.equal(mapped.entities.find((item: { id: string }) => item.id === "calendar").evidenceDeclarations, 0);
  await run(["validate", "--base", setup, "--head", base]);
  if (workOnly) {
    stage("Index initial workspace for team checks");
    assert.equal(await publish("manual"), base);
    await owner.setViewportSize({ width: 1440, height: 900 });
    return;
  }
  stage("Owner loads private agent inventory");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.reload();
  await owner.getByText("No agent credentials yet.", { exact: true }).waitFor();
  stage("Owner creates a private agent credential");
  await owner.getByLabel("Agent name", { exact: true }).fill("Calendar agent");
  const [issued] = await Promise.all([
    owner.waitForResponse(r => r.url() === api + "/agents" && r.request().method() === "POST"),
    button(owner, "Create credential").click(),
  ]);
  assert.equal(issued.status(), 200);
  stage("Owner saves the private credential");
  const dialog = owner.getByRole("dialog", { name: "Save your agent token" });
  await dialog.waitFor();
  const token = await dialog.getByLabel("Agent token", { exact: true }).inputValue();
  assert.ok(/^nsa_[a-zA-Z0-9_-]{43}$/u.test(token));
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  stage("Manager cannot list agent credentials");
  const readerRef = (await (await reader.request.get(api + "/notifications")).json()).sessionRef;
  assert.equal((await reader.request.get(api + "/agents", { headers: { "x-nutshell-session": readerRef } })).status(), 404);
  const server = createServer((request, response) => {
    if (request.url !== "/calendar") return response.writeHead(404).end();
    response.writeHead(200, { "Content-Type": "text/html" }).end(readFileSync(join(cwd, "calendar.html")));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const target = "http://127.0.0.1:" + address.port;
  try {
    for (const [index, ref] of ["agenda", "columns"].entries()) {
      stage("clean implementation and capture " + ref);
      if (index) write("calendar.html", calendar(true));
      const source = index ? await commit("Implement calendar " + ref, "calendar.html") : base;
      const capture = ["evidence", "capture", "--ref", ref, "--repo-id", "8123", "--repo", name,
        "--entity", "calendar", "--route", "/calendar", "--state", "Week", "--viewport", "960x540",
        "--environment", "controlled", "--target", target, "--ready", "main", "--exclude", "/login"];
      assert.equal((await run([...capture, "--preview"])).preview, true);
      await run(capture);
      stage("private upload and pending isolation " + ref);
      if (!index) {
        await assert.rejects(run(["evidence", "upload", "--ref", ref], "nsa_" + "x".repeat(43)));
        assert.equal((await run(["evidence", "status", "--ref", ref])).jobs[0].upload, "failed");
      }
      const result = await run(["evidence", "retry", "--ref", ref], token);
      const id = result.evidence.asset_id;
      refs.push(id);
      assert.equal(result.evidence.source_revision, source);
      assert.equal((await run(["evidence", "retry", "--ref", ref], token)).evidence.asset_id, id);
      const asset = api + "/evidence/" + id;
      assert.equal((await owner.request.get(asset)).status(), 200);
      assert.equal((await reader.request.get(asset)).status(), 404);
      assert.equal((await reader.request.get(asset + "?size=thumbnail")).status(), 404);
      assert.equal((await reader.request.get(asset.replace("/8123/", "/8124/"))).status(), 404);
      stage("record and index calendar " + ref);
      await run(["change", "add", "--id", ref, "--entity", "calendar", "--type", index ? "changed" : "added",
        "--summary", index ? "Group calendar events into weekday columns." : "Show the studio calendar as a daily agenda.",
        "--impact", "user_visible", "--technical-summary", "Use a CSS grid for the calendar " + ref + " layout.",
        "--rationale", "Let the studio plan the week from a shared calendar.", "--memory", note, "--evidence", ref,
        "--pr", index ? "82" : "81"]);
      const metadata = await commit("Describe calendar " + ref, ".nutshell/changes/" + ref + ".json");
      await run(["validate", "--base", base, "--head", metadata]);
      if (ref === "columns") {
        stage("open a private calendar pull request without changing the default branch");
        const before = await history();
        assert.ok(before.revision && before.status === "current");
        assert.equal(publishControlledTree(directory, cwd, { base: before.revision }), metadata);
        await checkPendingReview(owner, reader, directory, before.revision, metadata, refs, stage);
        assert.deepEqual(await history(), before);
        assert.equal((await reader.request.get(asset)).status(), 404);
      }
      assert.equal(await publish(index === 0 ? "manual" : "restart"), metadata);
      stage("read indexed visuals " + ref);
      const events = (await history("?entity=calendar")).entries;
      assert.deepEqual(events.map(event => event.id), index ? ["columns", "agenda"] : ["agenda"]);
      assert.equal(events[0]?.sourceRevision, metadata);
      assert.equal(events[0]?.visuals[0]?.status, "matched");
      assert.equal(events.at(-1)?.visuals[0]?.evidence.asset_id, refs[0]);
      assert.equal((await reader.request.get(asset)).status(), 200);
      assert.equal((await reader.request.get(api + "/history/" + ref + "?path=" + encodeURIComponent(note))).status(), 200);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
  stage("stale evidence and nonvisual change");
  assert.equal((await run(["evidence", "status", "--ref", "agenda"])).jobs[0].status, "stale");
  write("reminders.js", "export const reminderHours = 24;\n");
  await commit("Give reminders a full day of notice", "reminders.js");
  await run(["change", "add", "--id", "notice", "--entity", "reminders", "--type", "changed",
    "--summary", "Schedule reminders a day in advance.", "--impact", "internal",
    "--technical-summary", "Move the default reminder delay to 24 hours.", "--rationale", "Allow the team time to reschedule.",
    "--nonvisual", "Only the reminder worker changed."]);
  const current = await commit("Explain the reminder schedule", ".nutshell/changes/notice.json");
  await run(["impact", "--base", base, "--head", current]);
  await run(["validate", "--base", base, "--head", current]);
  await publish("push");
  assert.deepEqual((await history("?entity=calendar")).missingUpdates, []);
  assert.equal((await history()).entries[0]?.change.nonvisual_reason, "Only the reminder worker changed.");
  assert.equal((await history("?before=columns&entity=calendar")).entries[0]?.id, "agenda");
  console.log("Verified queued replay, publication on the first attempt after restart, private image access and original notes.");
  stage("Product Map workspace hydration");
  await reader.goto(repo + "/workspace");
  await reader.locator('.workspace-shell[aria-busy="false"]').waitFor();
  try {
    await checkVisualPages(reader, directory, stage);
  } catch {
    // This context contains only the synthetic reader and controlled project.
    if (reader.url().startsWith(repo + "/workspace")) {
      await reader.screenshot({ path: join(directory, "visual-check.png") }).catch(() => {});
    }
    throw new Error("Visual workspace verification failed.");
  }
  await reader.goto(repo);
  await owner.reload();
  stage("inspect the repository-specific mapping request by keyboard");
  await owner.setViewportSize({ width: 320, height: 740 });
  await owner.locator("summary").filter({ hasText: "Map this repository with your coding agent" }).press("Enter");
  const prompt = owner.getByRole("textbox", { name: "First mapping pass request" });
  const text = await prompt.inputValue();
  assert.ok(text.includes("8123") && text.includes(current) && text.includes("nutshell map --json"));
  // Verify the copy action with a page-local sink. Never touch the system clipboard.
  await owner.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => { document.documentElement.dataset.mappingCopied = value; },
    } });
  });
  await button(owner, "Copy mapping request").press("Enter");
  await owner.getByText("Mapping request copied.", { exact: true }).waitFor();
  assert.equal(await owner.evaluate(() => document.documentElement.dataset.mappingCopied), text);
  await checkWidth(owner);
  await owner.setViewportSize({ width: 1440, height: 900 });
  stage("manual reconciliation of an unrecorded calendar edit");
  write("calendar.html", calendar(true).replace("December 2026", "January 2027"));
  await commit("Update the calendar without an agent", "calendar.html");
  await publish("manual");
  const missed = await history("?entity=calendar");
  assert.deepEqual(missed.missingUpdates, ["calendar"]);
  assert.deepEqual(missed.entries.map(event => event.id), ["columns", "agenda"]);
  assert.deepEqual((await history("?entity=reminders")).missingUpdates, []);
  await reader.goto(repo + "/workspace");
  await reader.locator('.workspace-shell[aria-busy="false"]').waitFor();
  await openCalendarMap(reader, stage);
  await reader.getByText("Source needs review.", { exact: true }).waitFor();
  assert.equal(await reader.locator(".workspace-graph-details .evidence-thumbnail").count(), 0);
  await reader.setViewportSize({ width: 320, height: 740 });
  await checkWidth(reader);
  await reader.screenshot({ path: join(directory, "missed-update.png") });
  await button(reader, "View visual timeline").press("Enter");
  await reader.getByText("Source needs review. These captures describe earlier revisions.").waitFor();
  await reader.getByRole("button", { name: /^Enlarge After/, disabled: false }).waitFor();
  await checkWidth(reader);
  await reader.setViewportSize({ width: 1440, height: 900 });
  await reader.goto(repo);
  // Each feature has an implementation and a metadata commit. Hold both
  // features back from the provider until the single March reconciliation.
  const template = readFileSync(join(cwd, note), "utf8");
  async function recordMonth(month: string, pull: string, prior: string) {
    stage("record a fresh offline agent import for " + month);
    const id = month.toLowerCase();
    const updated = calendar(true).replace("December 2026", month + " 2027");
    write("calendar.html", updated);
    const source = await commit("Move the calendar into " + month, "calendar.html");
    // Render separately without a user session, external pages or scripts.
    const offline = await reader.context().browser()!.newContext({ viewport: { width: 960, height: 540 },
      offline: true, javaScriptEnabled: false });
    const image = join(directory, id + ".png");
    try {
      const page = await offline.newPage();
      await page.setContent(updated);
      await page.screenshot({ path: image, mask: [page.locator("[data-nutshell-mask]")] });
    } finally { await offline.close(); }
    const imported = ["evidence", "import", "--ref", id, "--repo-id", "8123", "--repo", name,
      "--entity", "calendar", "--route", "/calendar", "--state", "Week", "--viewport", "960x540",
      "--environment", "controlled", "--file", image];
    assert.equal((await run([...imported, "--preview"])).preview, true);
    assert.equal((await run(imported)).capture.source_revision, source);
    const evidence = (await run(["evidence", "upload", "--ref", id], token)).evidence;
    assert.equal(evidence.method, "import");
    const summary = "Show " + month + " in the weekly calendar.";
    await run(["change", "add", "--id", id, "--entity", "calendar", "--type", "changed",
      "--summary", summary, "--impact", "user_visible",
      "--technical-summary", "Update the calendar month heading.", "--rationale", "Plan the studio schedule for " + month + ".",
      "--memory", note, "--evidence", id, "--pr", pull]);
    write(note, template.replace("## Decision", "## Decision\n\n" + summary));
    const revision = await commit("Record the " + month + " calendar", note, ".nutshell/changes/" + id + ".json");
    await run(["validate", "--base", prior, "--head", revision]);
    assert.equal((await reader.request.get(api + "/evidence/" + evidence.asset_id)).status(), 404);
    return { id, source, revision, asset: evidence.asset_id, summary };
  }
  const february = await recordMonth("February", "84", current);
  const march = await recordMonth("March", "85", february.revision);
  stage("recover both changes, private images and original notes in one sync");
  assert.equal(await publish("manual"), march.revision);
  const repaired = await history("?entity=calendar");
  assert.equal(repaired.revision, march.revision);
  assert.deepEqual(repaired.missingUpdates, []);
  assert.deepEqual(repaired.entries.map(entry => entry.id), ["march", "february", "columns", "agenda"]);
  assert.deepEqual(repaired.entries[0]?.precedingGaps, []);
  assert.ok(repaired.entries[1]?.precedingGaps.includes("calendar"));
  for (const [index, recorded] of [march, february].entries()) {
    const entry = repaired.entries[index]!;
    assert.equal(entry.sourceRevision, recorded.revision);
    assert.equal(entry.visuals[0]?.status, "matched");
    assert.equal(entry.visuals[0]?.evidence.source_revision, recorded.source);
    assert.equal(entry.visuals[0]?.evidence.asset_id, recorded.asset);
    const original = await reader.request.get(api + "/history/" + entry.id + "?path=" + encodeURIComponent(note));
    assert.equal(original.status(), 200);
    const memory = await original.json();
    assert.equal(memory.sourceRevision, recorded.revision);
    assert.ok(memory.markdown.includes(recorded.summary));
  }
  stage("compare March with February and stop at the January gap");
  await reader.goto(repo + "/workspace");
  await reader.locator('.workspace-shell[aria-busy="false"]').waitFor();
  await openCalendarMap(reader, stage);
  await reader.locator(".workspace-graph-details .evidence-thumbnail:enabled").waitFor();
  await button(reader, "View visual timeline").click();
  await reader.getByRole("button", { name: /^Enlarge Before/, disabled: false }).waitFor();
  await reader.getByRole("button", { name: /^Enlarge After/, disabled: false }).waitFor();
  await reader.screenshot({ path: join(directory, "delayed-comparison.png") });
  await button(reader, "Previous change · " + february.summary).click();
  await reader.getByText(/No reliable baseline/).waitFor();
  assert.equal(await reader.getByRole("button", { name: /^Enlarge Before/ }).count(), 0);
  await reader.goto(repo);
  await owner.reload();
  console.log("Passed installed CLI capture, retry, signed redelivery, private previews, delayed comparison and original notes.");
  return api + "/evidence/" + refs[0];
}

async function checkPendingReview(owner: Page, reader: Page, directory: string, base: string, head: string,
  assets: string[], stage: (name: string) => void) {
  const endpoint = api + "/visual-review?pull=82";
  const session = async (page: Page) => {
    const response = await page.request.get(api + "/notifications");
    assert.equal(response.status(), 200);
    return { origin, "x-nutshell-session": (await response.json()).sessionRef };
  };
  const ownerHeaders = await session(owner);
  async function role(value: "manager" | "viewer") {
    const response = await owner.request.post(origin + "/api/workspace-access", {
      headers: ownerHeaders, maxRedirects: 0,
      data: { repositoryId: "8123", command: { action: "role", githubId: "7102", role: value } },
    });
    assert.equal(response.status(), 200);
  }
  async function denied() {
    const result = await reader.request.get(endpoint, { headers: await session(reader), maxRedirects: 0 });
    assert.equal(result.status(), 404);
    assert.equal(result.headers()["cache-control"], "private, no-store");
    assert.deepEqual(await result.json(), { status: "unavailable" });
  }
  stage("deny pending comparisons to a Manager and a Viewer");
  await denied();
  await role("viewer");
  await denied();
  await role("manager");
  stage("compare the proposed calendar against the indexed agenda");
  await owner.bringToFront();
  await owner.reload();
  const panel = owner.locator("details.visual-review");
  const toggle = panel.locator("summary").filter({ hasText: "Compare a pull request" });
  await toggle.press("Enter");
  await owner.getByLabel("Pull request number", { exact: true }).fill("82");
  const [response] = await Promise.all([
    owner.waitForResponse(endpoint),
    button(owner, "Compare changes").press("Enter"),
  ]);
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  const review: VisualReview = await response.json();
  assert.equal(review.pullNumber, 82);
  assert.equal(review.baseRevision, base);
  assert.equal(review.headRevision, head);
  assert.deepEqual(review.proposals.map(change => change.id), ["columns"]);
  assert.equal(review.proposals[0]?.visuals[0]?.status, "matched");
  stage("verify both private previews and clear the unmerged comparison");
  await panel.getByText("Unmerged", { exact: true }).waitFor();
  assert.deepEqual(await panel.locator(".setup-revision code").allTextContents(), [base, head]);
  const link = panel.getByRole("link", { name: "PR #82", exact: true });
  assert.equal(await link.getAttribute("href"), "https://github.com/" + name + "/pull/82");
  for (const [index, label] of [/^Enlarge Before/, /^Enlarge Proposed/].entries()) {
    const image = panel.getByRole("button", { name: label, disabled: false }).locator("img");
    assert.equal(await image.evaluate((element: HTMLImageElement) => element.currentSrc),
      api + "/evidence/" + assets[index] + "?size=thumbnail");
  }
  await checkWidth(owner);
  await panel.screenshot({ path: join(directory, "pending-comparison.png") });
  await owner.setViewportSize({ width: 320, height: 740 });
  await checkWidth(owner);
  await toggle.press("Enter");
  await panel.locator(".review-images").waitFor({ state: "detached" });
  await owner.setViewportSize({ width: 1440, height: 900 });
  await reader.bringToFront();
}

async function openCalendarMap(reader: Page, stage: (name: string) => void) {
  stage("Product Map palette");
  await reader.keyboard.press("Control+P");
  const palette = reader.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox", { name: "Search commands and files" }).fill("Product Map");
  await palette.getByRole("option", { name: "Product Map", exact: true }).click();
  stage("Product Map selection");
  const map = reader.getByRole("region", { name: "Product Map", exact: true });
  if (!await map.getByRole("list", { name: "Graph nodes" }).isVisible()) {
    await map.getByRole("button", { name: "List view", exact: true }).click();
  }
  await map.getByRole("list", { name: "Graph nodes" }).getByRole("button", { name: "Calendar", exact: true }).click();
}

async function checkVisualPages(reader: Page, directory: string, stage: (name: string) => void) {
  await openCalendarMap(reader, stage);
  stage("Product Map preview");
  const preview = reader.locator(".workspace-graph-details .evidence-thumbnail:enabled img");
  await preview.waitFor();
  const previewURL = await preview.evaluate((element: HTMLImageElement) => element.currentSrc);
  assert.ok(previewURL.startsWith(api + "/evidence/") && previewURL.endsWith("?size=thumbnail"));
  assert.deepEqual(await preview.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]), [640, 360]);
  await checkWidth(reader);
  await reader.screenshot({ path: join(directory, "product-map.png") });
  stage("historical visual comparison");
  await button(reader, "View visual timeline").click();
  await reader.getByRole("heading", { name: "Visual comparison" }).waitFor();
  assert.equal(await reader.getByRole("link", { name: "#82", exact: true }).getAttribute("href"), "https://github.com/" + name + "/pull/82");
  stage("historical image loading");
  await reader.getByRole("button", { name: /^Enlarge Before/, disabled: false }).waitFor();
  await reader.screenshot({ path: join(directory, "comparison.png") });
  stage("historical image enlargement");
  await reader.getByRole("button", { name: /^Enlarge After/, disabled: false }).click();
  const full = reader.getByRole("region", { name: "Enlarged image" }).locator("img");
  await full.waitFor();
  assert.deepEqual(await full.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return [image.currentSrc, image.naturalWidth, image.naturalHeight];
  }), [previewURL.split("?")[0], 960, 540]);
  await reader.keyboard.press("Escape");
  await reader.setViewportSize({ width: 320, height: 740 });
  await checkWidth(reader);
  await reader.setViewportSize({ width: 1440, height: 900 });
}
