import assert from "node:assert/strict";
import type { Page, Locator } from "playwright";
import { checkWidth } from "./verify-account-review.ts";

const origin = "https://127.0.0.1:3443";
const repo = origin + "/app/repos/8123";
const draft = origin + "/api/repos/8123/markdown";
const proposal = draft + "-proposal";
const path = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const button = (scope: Locator | Page, name: string) => scope.getByRole("button", { name, exact: true, disabled: false });

export async function verifyConnectedEditor(owner: Page, manager: Page, stage: (step: string) => void) {
  stage("open the connected note as a GitHub writer");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(repo + "/workspace");
  await owner.locator('.workspace-shell[aria-busy="false"]').waitFor();
  for (const name of ["nutshell-vault", "features", "nutshell-setup"]) {
    const folder = owner.locator("details.workspace-tree-group:not([open]) > summary").filter({ hasText: name });
    if (await folder.first().isVisible()) await folder.first().click();
  }
  await button(owner, path).press("Enter");
  stage("compact explorer keyboard navigation");
  await owner.setViewportSize({ width: 390, height: 520 });
  await owner.locator('.workspace-main[data-compact="true"]').waitFor();
  const explorer = button(owner.getByRole("navigation", { name: "Workspace controls" }), "Explorer");
  await explorer.press("Enter");
  await button(owner.getByRole("navigation", { name: "Repository explorer" }), "Find & open").press("Enter");
  const search = owner.getByLabel("Search commands and files", { exact: true });
  await search.fill("Focus pane content");
  await search.press("Enter");
  await owner.locator('.workspace-pane[data-focused="true"] [role="tabpanel"]:focus').waitFor();
  assert.equal(await explorer.getAttribute("aria-pressed"), "false");
  await checkWidth(owner);
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.locator('.workspace-main[data-compact="false"]').waitFor();
  const firstRead = owner.waitForResponse(response => response.url().startsWith(draft + "?path="));
  await button(owner, "Edit draft").press("Enter");
  const initial = await firstRead;
  assert.equal(initial.status(), 200);
  const session = await initial.request().headerValue("x-nutshell-session");
  assert.ok(session);
  const headers = { origin, "x-nutshell-session": session };
  const base = await initial.json();
  assert.equal(base.draft, null);
  const editor = owner.locator('.cm-content[aria-label="Markdown editor"][contenteditable="true"]');
  const dialog = owner.getByRole("dialog", { name: "Review pull request" });
  let head: string | null = null;
  for (const [index, label] of ["Open pull request", "Update pull request"].entries()) {
    stage("save private note version " + (index + 1));
    const change = "Review calendar version " + (index + 1) + ".";
    await editor.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await editor.press("Enter");
    await owner.keyboard.insertText(change);
    const waitForSave = owner.waitForResponse(response => response.url() === draft && response.request().method() === "PATCH");
    await button(owner, "Save draft").press("Enter");
    const saved = await waitForSave;
    assert.equal(saved.status(), 200);
    const { draft: current } = await saved.json();
    assert.equal(current.version, index + 1);
    assert.ok(current.markdown.includes(change));
    await owner.getByText("Draft saved", { exact: true }).waitFor();
    if (!index) {
      stage("private draft isolation and stale save");
      const location = "?path=" + encodeURIComponent(path);
      for (const url of [draft, draft + location, proposal + location]) {
        const response = await manager.request.get(url, { headers, maxRedirects: 0 });
        assert.equal(response.status(), 404);
        assert.deepEqual(await response.json(), { status: "unavailable" });
      }
      const other = await owner.request.patch(draft, { headers, maxRedirects: 0,
        data: { path, sourceRevision: base.sourceRevision, markdown: "Uncommitted change", version: 0 } });
      assert.equal(other.status(), 409);
      assert.equal((await other.json()).draft.markdown, current.markdown);
    }

    stage("inspect the exact changed note before " + label);
    const preview = owner.waitForResponse(r => r.url() === proposal && r.request().method() === "POST");
    await button(owner, "Review changes").click();
    const candidate = await preview;
    assert.equal(candidate.status(), 200);
    assert.equal(candidate.request().postDataJSON().expectedHead, head);
    const { files } = await candidate.json();
    assert.deepEqual(files, [{ path, before: base.source, after: current.markdown }]);
    await dialog.getByRole("heading", { name: "After", exact: true }).waitFor();
    assert.ok(await dialog.getByRole("button", { name: label }).isDisabled());
    if (!index) {
      await owner.setViewportSize({ width: 320, height: 740 });
      await checkWidth(owner);
      await owner.setViewportSize({ width: 1440, height: 900 });
    }
    await dialog.getByRole("checkbox").press("Space");
    stage("confirm " + label + " through the controlled GitHub adapter");
    const complete = owner.waitForResponse(r => r.url() === proposal && r.request().method() === "POST");
    await button(dialog, label).press("Enter");
    const result = await complete;
    assert.equal(result.status(), 200);
    const { proposal: published } = await result.json();
    assert.equal(published.status, "open");
    assert.equal(published.url, "https://github.com/review-org/review-project/pull/93");
    assert.notEqual(published.headRevision, head);
    head = published.headRevision;
    const link = owner.getByRole("link", { name: "Open on GitHub" });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), published.url);
    const replay = await owner.request.post(proposal, { headers, maxRedirects: 0, data: result.request().postDataJSON() });
    assert.equal(replay.status(), 200);
    assert.deepEqual((await replay.json()).proposal, published);
    const unchanged = await owner.request.get(draft + "?path=" + encodeURIComponent(path), { headers, maxRedirects: 0 });
    const refreshed = await unchanged.json();
    assert.equal(refreshed.source, base.source);
    assert.equal(refreshed.draft.version, index + 1);
  }
  await owner.goto(repo);
  console.log("Verified connected Markdown draft, write isolation, reviewed open and update, idempotent retry and unchanged default source.");
}
