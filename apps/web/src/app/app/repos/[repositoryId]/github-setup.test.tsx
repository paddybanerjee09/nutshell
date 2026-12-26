import type { GitHubSetupReadResult } from "@nutshell/server/github-app";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GitHubMappingRequest, GitHubSetupProposal } from "./github-setup";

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
  it("offers a selectable first-pass request with the observed target and controlled baseline workflow", () => {
    const html = renderToStaticMarkup(<GitHubMappingRequest repositoryId="71" sourceRevision={proposal.sourceRevision} />);
    for (const value of ["Map this repository with your coding agent", "First mapping pass request", "Copy mapping request",
      "Target GitHub repository ID 71", proposal.sourceRevision, "nutshell map --json", "nutshell entity add --help",
      "controlled data", "nutshell evidence capture", "nutshell evidence import", "Keep credentials out of chat"]) {
      expect(html).toContain(value);
    }
    expect(html).toContain("<textarea");
    expect(html).not.toMatch(/<form|<a |<script/u);
    const invalid = renderToStaticMarkup(<GitHubMappingRequest repositoryId="71" sourceRevision="unverified text" />);
    expect(invalid).toContain("Refresh setup");
    expect(invalid).not.toMatch(/unverified text|Copy mapping request/u);
  });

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
    expect(html).toContain("first-pass mapping");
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
