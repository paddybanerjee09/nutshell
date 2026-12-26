import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { Page } from "playwright";
import type { VisualHistory } from "../packages/core/src/visual-history.ts";
import { messagingChecks } from "./verify-messaging.ts";

const origin = "https://127.0.0.1:3443";
const api = origin + "/api/repos/8123";

export type VisualOptions = {
  directory: string;
  webhookKey: string;
  workOnly: boolean;
  restartSync: (whileStopped: () => Promise<void>) => Promise<void>;
};

// Replay the exact signed bytes and delivery ID against the isolated app only.
export async function replay(page: Page, key: string, event: "push" | "installation" | "github_app_authorization", body: object) {
  const data = JSON.stringify(body);
  const id = randomUUID();
  const headers = { "content-type": "application/json", "x-github-event": event, "x-github-delivery": id,
    "x-hub-signature-256": "sha256=" + createHmac("sha256", key).update(data).digest("hex") };
  for (const status of ["accepted", "duplicate"]) {
    const result = await page.request.post(origin + "/api/github/webhook", { headers, data, maxRedirects: 0 });
    assert.equal(result.status(), 202);
    assert.deepEqual(await result.json(), { status });
  }
  return id;
}

export async function verifyRevocation(owner: Page, webhookKey: string, stage: (name: string) => void) {
  stage("access the original private images as Owner after the backup check");
  await owner.goto("/app/repos/8123");
  await owner.getByText("Your Nutshell role · Owner", { exact: false }).waitFor();
  const board = await messagingChecks.board(owner);
  assert.equal(board.role, "owner");
  const history = await owner.request.get(api + "/history?entity=calendar", { maxRedirects: 0 });
  assert.equal(history.status(), 200);
  const { entries }: VisualHistory = await history.json();
  assert.deepEqual(entries.map(entry => entry.id), ["march", "february", "columns", "agenda"]);
  assert.deepEqual(entries[0]?.precedingGaps, []);
  assert.ok(entries[1]?.precedingGaps.includes("calendar"));
  const assets = entries.map(entry => {
    const visual = entry.visuals[0];
    assert.ok(visual?.status === "matched" && /^asset_[0-9a-f-]{36}$/u.test(visual.evidence.asset_id));
    return "/evidence/" + visual.evidence.asset_id;
  });
  assert.equal(new Set(assets).size, 4);
  const thumbnails = assets.map(path => path + "?size=thumbnail");
  for (const path of thumbnails) {
    const response = await owner.request.get(api + path, { maxRedirects: 0 });
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["content-type"], "image/webp");
    assert.equal(response.headers()["cache-control"], "private, no-store");
    assert.ok((await response.body()).length > 0);
  }
  for (const path of assets) {
    const image = await owner.request.get(api + path, { maxRedirects: 0 });
    assert.equal(image.status(), 200);
    assert.match(image.headers()["content-type"] ?? "", /^image\//u);
    assert.ok((await image.body()).length > 0);
  }
  stage("suspend the controlled GitHub App and deny previously authorized workspace reads and sends");
  await replay(owner, webhookKey, "installation", { action: "suspend", installation: { id: 8484, account: { id: 8111 } } });
  for (const path of [...assets, ...thumbnails, "/snapshot", "/history", "/tasks", "/notes", "/notifications", "/messages"]) {
    const response = await owner.request.get(api + path, { maxRedirects: 0 });
    assert.equal(response.status(), 404);
    assert.equal(response.headers()["cache-control"], "private, no-store");
    const team = path === "/tasks" || path === "/notes";
    assert.deepEqual(await response.json(), { status: "unavailable", ...(team && { message: "This repository is unavailable." }) });
  }
  await messagingChecks.command(owner, "8123", board.sessionRef, {
    action: "send", roomId: board.room.id, nonce: randomUUID(), body: "Attempted after suspension",
  }, true);
  await owner.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await owner.getByRole("heading", { name: "Page unavailable" }).waitFor();
  await owner.goto("/app");
  await owner.getByText("No repositories are available yet.", { exact: true }).waitFor();
  await owner.getByText("7101", { exact: true }).waitFor();
  stage("revoke the controlled Owner authorization and end the active session");
  await replay(owner, webhookKey, "github_app_authorization", { action: "revoked", sender: { id: 7101 } });
  await owner.goto("/app");
  await owner.waitForURL(origin + "/login");
  assert.equal((await owner.request.get(api + assets[0], { maxRedirects: 0 })).status(), 404);
}
