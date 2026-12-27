import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GitHubIdentity, RepositoryList } from "./repository-list";

const project = { id: "14", name: "orchard/tools", role: "read", description: "Release tools" };

describe("repository directory", () => {
  it("shows a selectable numeric identity and defers clipboard access until hydration", () => {
    const html = renderToStaticMarkup(<GitHubIdentity id="7101" />);
    expect(html).toContain("<strong>7101</strong>");
    expect(html).toContain('aria-label="Copy GitHub user ID"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('role="status"');
  });

  it("offers a filter for multiple repositories and links only to encoded internal IDs", () => {
    const html = renderToStaticMarkup(<RepositoryList repositories={[project, {
      id: "22?extra=1", name: "orchard/another", description: "<img src='/external' />",
    }]} />);
    expect(html).toContain('aria-label="Filter repositories by name"');
    expect(html).toContain("2 of 2");
    expect(html).toContain('href="/app/repos/22%3Fextra%3D1"');
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
  });

  it("keeps a single workspace directly reachable without an empty filter", () => {
    const html = renderToStaticMarkup(<RepositoryList repositories={[project]} />);
    expect(html).toContain('aria-label="Available repositories"');
    expect(html).toContain('href="/app/repos/14"');
    expect(html).toContain("GitHub role · read");
    expect(html).toContain(project.name);
    expect(html).not.toContain('type="search"');
  });
});
