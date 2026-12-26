import type { GitHubSetupReadResult } from "@nutshell/server/github-app";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GitHubSetupProposal } from "./github-setup";

const proposal: Extract<GitHubSetupReadResult, { status: "ready" }> = {
  status: "ready", sourceRevision: "a".repeat(40), canConfigure: true,
  files: [
    { action: "append", path: "AGENTS.md", content: "New instructions" },
    { action: "create", path: ".nutshell/config.json", content: "<img src='private' />" },
  ],
};

function show(result = proposal, canConfigure = true) {
  const onOpen = vi.fn();
  const html = renderToStaticMarkup(<GitHubSetupProposal result={result} canConfigure={canConfigure} opening={false} onOpen={onOpen} />);
  expect(onOpen).not.toHaveBeenCalled();
  return html;
}

describe("GitHub setup review", () => {
  it("offers keyboard disclosures for plain text only and identifies precisely what each file would change", () => {
    const html = show();
    expect(html).toContain("Preview proposed files (2)");
    expect(html).toContain("Append to <bdi>AGENTS.md</bdi>");
    expect(html).toContain("Create <bdi>.nutshell/config.json</bdi>");
    expect(html).toContain("<code>New instructions</code>");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).toContain('aria-label="Proposed text for AGENTS.md"');
    expect(html).toContain("Create setup pull request");
  });

  it("labels an optional upgrade separately and shows it only as a proposal", () => {
    const html = show({ ...proposal, files: [{ path: "AGENTS.md", action: "upgrade", content: "Updated workflow" }] });
    expect(html).toContain("Nutshell is configured");
    expect(html).toContain("Preview updated instructions");
    expect(html).toContain("Update Nutshell section in");
    expect(html).toContain("Create instruction update pull request");
    expect(html).not.toContain("Create setup pull request");
  });

  it("requires both forms of authority and available preview text before offering a write", () => {
    for (const html of [show(proposal, false), show({ ...proposal, canConfigure: false }), show({ ...proposal, files: [] })]) {
      expect(html).not.toContain("<button");
    }
  });
});
