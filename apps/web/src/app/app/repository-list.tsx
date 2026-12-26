"use client";

import type { Repository } from "@nutshell/server/runtime";
import { Check, ChevronRight, Copy, FolderGit2, Search } from "lucide-react";
import { useState } from "react";
import { useHydrated } from "../use-hydrated";

export function GitHubIdentity({ id }: { id: string }) {
  const hydrated = useHydrated();
  const [result, setResult] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setResult("Copied");
    } catch {
      setResult("Select your ID to copy it manually.");
    }
  }

  return <div className="repository-identity">
    Your GitHub user ID <strong>{id}</strong>
    <button type="button" className="quiet-button" onClick={() => void copy()}
      onBlur={() => setResult("")} disabled={!hydrated} aria-label="Copy GitHub user ID">
      {result === "Copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
    </button>
    <span role="status">{result}</span>
  </div>;
}

export function RepositoryList({ repositories }: { repositories: Repository[] }) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matching = repositories.filter(item => item.name.toLowerCase().includes(query));
  return <>
    {(repositories.length > 1 || filter) && <label className="repository-search">
      <Search aria-hidden />
      <input type="search" aria-label="Filter repositories by name" autoComplete="off"
        placeholder="Filter by name" value={filter} onChange={event => setFilter(event.currentTarget.value)} />
      <span role="status">{matching.length} of {repositories.length}</span>
    </label>}
    {!matching.length ? <p>No matches. Try a different repository name.</p> :
      <ul className="repository-list" aria-label="Available repositories">
        {matching.map(({ id, name, description, role }) => (
          <li key={id}>
            <a href={`/app/repos/${encodeURIComponent(id)}`}>
              <FolderGit2 aria-hidden />
              <span>
                <strong><bdi>{name}</bdi></strong>
                {description && <span><bdi>{description}</bdi></span>}
                {role && <small>GitHub role · {role}</small>}
              </span>
              <ChevronRight aria-hidden />
            </a>
          </li>
        ))}
      </ul>}
  </>;
}
