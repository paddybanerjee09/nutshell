import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page, Response } from "playwright";
import { downloadPageSchema, type DownloadPage, type WorkspaceDownloadRequest } from "../packages/core/src/personal-download.ts";

const origin = "https://127.0.0.1:3443";
const workspace = origin + "/api/repos/8123/download";

function assertFile<K extends DownloadPage["kind"]>(value: unknown, kind: K, pages: DownloadPage[]):
  asserts value is Extract<DownloadPage, { kind: K }> & { part: 1; hasMore: false } {
  const first = { ...pages[0]! };
  if ("nextCursor" in first) delete first.nextCursor;
  const records = pages.flatMap<unknown>(part => part.records);
  assert.deepEqual(value, { ...first, kind, records, part: 1, hasMore: false });
}

// Inspect the actual browser file, including all continuation pages. Keep it
// in Playwright's isolated temporary storage and remove it after the check.
export async function personalFile<K extends DownloadPage["kind"]>(page: Page, kind: K, expectedPages = 1) {
  const endpoint = kind === "account" ? origin + "/api/account/download" : workspace;
  const responses: Response[] = [];
  function capture(response: Response) {
    if (response.url() === endpoint && response.request().method() === "POST") responses.push(response);
  }
  const control = page.getByRole("button", { name: "Download my " + kind, exact: true, disabled: false });
  await control.waitFor();
  page.on("response", capture);
  try {
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: expectedPages * 30_000 + 5_000 }), control.press("Enter"),
    ]);
    try {
      assert.equal(download.suggestedFilename(), "nutshell-" + kind + ".json");
      assert.equal(responses.length, expectedPages);
      const pages = await Promise.all(responses.map(async response => {
        assert.equal(response.status(), 200);
        assert.equal(response.headers()["cache-control"], "private, no-store");
        const data = downloadPageSchema.parse(await response.json());
        assert.equal(data.kind, kind);
        if (data.kind !== "account") assert.equal(data.repository, "review-org/review-project");
        return data;
      }));
      const raw = await readFile(await download.path(), "utf8");
      assert.doesNotMatch(raw, /"(?:token|ref|sessionRef|accessToken|refreshToken|password|userId|authorId|creatorId|assigneeId|roomId|participationId|nextCursor|nonce|ipAddress|userAgent)"\s*:/u);
      const file: unknown = JSON.parse(raw);
      assertFile(file, kind, pages);
      return file;
    } finally {
      await download.delete();
    }
  } finally {
    page.off("response", capture);
  }
}

export async function denyWorkspaceFile(page: Page, sessionRef: string, data: WorkspaceDownloadRequest) {
  const response = await page.request.post(workspace, {
    headers: { origin, "x-nutshell-session": sessionRef }, data, maxRedirects: 0,
  });
  assert.equal(response.status(), 404);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  assert.deepEqual(await response.json(), { status: "unavailable" });
}
