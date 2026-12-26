"use client";

import type { FixtureDraftProposal } from "@nutshell/server/fixture-draft-proposals";
import type { ConnectedProposal } from "@nutshell/core/connected-editor";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useWorkspaceProposals } from "./workspace-proposals";
import { draftBody, editorRequest, type DraftConflict as Conflict, type Editing, type EditorScope, type SavedDraft } from "./connected-editor";

type NewDraftInput = { path: string; title: string; sourceRevision: string };
type ReadyResponse = { status: "ready"; source: string; sourceRevision: string; draft: SavedDraft | null };
type DraftEntry = Editing | { kind: "loading" } | { kind: "unavailable"; message: string };

type WorkspaceDrafts = {
  canEdit: boolean;
  editor: EditorScope | null;
  entries: ReadonlyMap<string, DraftEntry>;
  newPaths: readonly string[];
  newPathsReady: boolean;
  listUnavailable: boolean;
  create: (input: NewDraftInput) => Promise<string | null>;
  begin: (path: string) => Promise<void>;
  change: (path: string, markdown: string) => void;
  save: (path: string, approved?: Conflict) => Promise<void>;
  flagConflict: (path: string, version: number, conflict: Conflict) => void;
  acceptVersion: (path: string) => void;
  proposals: ReturnType<typeof useWorkspaceProposals>;
  propose: (path: string, indexedRevision?: string) => Promise<void>;
  acceptPublication: (proposal: FixtureDraftProposal | ConnectedProposal, source: string) => void;
};

const maxMarkdownBytes = 256 * 1024;
const DraftContext = createContext<WorkspaceDrafts | null>(null);

export function useWorkspaceDrafts() {
  return useContext(DraftContext);
}

function fromSaved(draft: SavedDraft, conflict: Conflict | null = null): Editing {
  return {
    kind: "editing", markdown: draft.markdown, baseline: draft.markdown, sourceRevision: draft.sourceRevision,
    version: draft.version, saving: false, error: null, conflict,
  };
}

function unavailableMessage(status: number, action: "open" | "save") {
  if (status === 403) return "Editing drafts requires current repository write access.";
  if (status === 404) return "This document is unavailable.";
  return action === "open" ? "Couldn’t open the draft. Try again." : "Couldn’t save the draft. Try again.";
}

export function WorkspaceDraftProvider({ repositoryId, repositoryName, canEdit, editorSession, children }: {
  repositoryId: string;
  repositoryName: string;
  canEdit: boolean;
  editorSession?: string;
  children: ReactNode;
}) {
  const entriesRef = useRef(new Map<string, DraftEntry>());
  const [entries, setEntries] = useState<ReadonlyMap<string, DraftEntry>>(entriesRef.current);
  const [newPaths, setNewPaths] = useState<readonly string[]>([]);
  const [newPathsReady, setNewPathsReady] = useState(false);
  const [denied, setDenied] = useState(false);
  const [listUnavailable, setListUnavailable] = useState(false);
  const editor = useMemo<EditorScope | null>(() => editorSession ? {
    session: editorSession, repositoryId, repositoryName, denied: () => setDenied(true),
  } : null, [editorSession, repositoryId, repositoryName]);
  const endpoint = "/api/repos/" + encodeURIComponent(repositoryId) + (editor ? "/markdown" : "/draft");
  const requestDraft = useCallback((url: string, init: RequestInit) =>
    editor ? editorRequest(editor, url, init) : fetch(url, init), [editor]);
  const proposals = useWorkspaceProposals(repositoryId, canEdit && !editor);
  const hasUnsaved = [...entries.values()].some((entry) =>
    entry.kind === "editing" && (entry.saving || entry.markdown !== entry.baseline));

  useEffect(() => {
    if (!canEdit) return;
    const request = new AbortController();
    async function loadNewPaths() {
      try {
        const response = await requestDraft(endpoint, {
          cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
        });
        if (!response.ok) throw new Error();
        if (!request.signal.aborted) {
          const { drafts } = await response.json() as { drafts: { path: string }[] };
          setNewPaths(drafts.map(({ path }) => path));
          setListUnavailable(false);
        }
      } catch {
        if (!request.signal.aborted) setListUnavailable(true);
      } finally {
        if (!request.signal.aborted) setNewPathsReady(true);
      }
    }
    void loadNewPaths();
    return () => request.abort();
  }, [canEdit, endpoint, requestDraft]);

  useEffect(() => {
    if (!hasUnsaved || denied) return;
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [hasUnsaved, denied]);

  const set = useCallback((path: string, entry: DraftEntry) => {
    const next = new Map(entriesRef.current);
    next.set(path, entry);
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const acceptPublication = useCallback((proposal: FixtureDraftProposal | ConnectedProposal, source: string) => {
    const current = entriesRef.current.get(proposal.path);
    if (proposal.status !== "merged" || !proposal.mergeRevision || current?.kind !== "editing" || current.saving ||
        current.sourceRevision !== proposal.baseRevision || current.version !== proposal.draftVersion ||
        current.markdown !== current.baseline || current.markdown !== source) return;
    set(proposal.path, fromSaved({ markdown: source, sourceRevision: proposal.mergeRevision, version: 0 }));
    setNewPaths((paths) => paths.includes(proposal.path) ? paths.filter((path) => path !== proposal.path) : paths);
  }, [set]);

  function updateEditing(path: string, update: (entry: Editing) => Editing) {
    const current = entriesRef.current.get(path);
    if (current?.kind === "editing") set(path, update(current));
  }

  const begin = useCallback(async (path: string) => {
    const current = entriesRef.current.get(path);
    if (!canEdit || current?.kind === "loading" || current?.kind === "editing") return;
    set(path, { kind: "loading" });
    try {
      const response = await requestDraft(endpoint + "?path=" + encodeURIComponent(path), {
        cache: "no-store", signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 409) {
        const conflict = await response.json() as Conflict;
        if (conflict.draft) set(path, fromSaved(conflict.draft, conflict));
        else set(path, { kind: "unavailable", message: "The repository source changed. Open the current snapshot to start a draft." });
        return;
      }
      if (!response.ok) {
        set(path, { kind: "unavailable", message: unavailableMessage(response.status, "open") });
        return;
      }
      const { source, sourceRevision, draft } = await response.json() as ReadyResponse;
      set(path, fromSaved(draft ?? { markdown: source, sourceRevision, version: 0 }));
    } catch {
      set(path, { kind: "unavailable", message: unavailableMessage(0, "open") });
    }
  }, [canEdit, endpoint, requestDraft, set]);

  async function create(input: NewDraftInput) {
    if (!canEdit) return "Creating a draft requires current repository write access.";
    try {
      const response = await requestDraft(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000), body: JSON.stringify(input),
      });
      if (response.status === 409) return "That path or the repository revision changed. Reopen the workspace before retrying.";
      if (response.status === 400) return "Enter a title and an unused .md path in the vault.";
      if (!response.ok) return unavailableMessage(response.status, "save");
      const { draft } = await response.json() as { status: "saved"; draft: SavedDraft };
      set(input.path, fromSaved(draft));
      setNewPaths((current) => current.includes(input.path) ? current : [...current, input.path]);
      return null;
    } catch {
      return "Couldn’t create the private draft. Try again.";
    }
  }

  function change(path: string, markdown: string) {
    if (!canEdit) return;
    updateEditing(path, (entry) => ({ ...entry, markdown }));
  }

  function flagConflict(path: string, version: number, conflict: Conflict) {
    const entry = entriesRef.current.get(path);
    if (entry?.kind === "editing" && !entry.saving && entry.version === version) set(path, { ...entry, conflict });
  }

  async function save(path: string, approved?: Conflict) {
    const entry = entriesRef.current.get(path);
    if (!canEdit || entry?.kind !== "editing" || entry.saving || (approved && !editor)) return;
    const payload = draftBody(path, entry, approved);
    if (!payload) return;
    const { markdown } = payload;
    if (new TextEncoder().encode(markdown).byteLength > maxMarkdownBytes) {
      set(path, { ...entry, error: "Drafts can contain up to 256 KiB of Markdown." });
      return;
    }
    set(path, { ...entry, saving: true, error: null });
    try {
      const response = await requestDraft(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify(payload),
      });
      if (response.status === 409) {
        const conflict = await response.json() as Conflict;
        // A concurrent save while rebasing still requires a source review.
        updateEditing(path, (current) => ({ ...current, saving: false,
          conflict: approved ? { ...conflict, reason: "source" } : conflict }));
      } else if (response.ok) {
        const { draft } = await response.json() as { status: "saved"; draft: SavedDraft };
        updateEditing(path, (current) => ({
          ...current, baseline: draft.markdown, sourceRevision: draft.sourceRevision, version: draft.version, saving: false, conflict: null,
        }));
      } else {
        updateEditing(path, (current) => ({ ...current, saving: false, error: unavailableMessage(response.status, "save") }));
      }
    } catch {
      updateEditing(path, (current) => ({ ...current, saving: false, error: unavailableMessage(0, "save") }));
    }
  }

  function acceptVersion(path: string) {
    if (!canEdit) return;
    const entry = entriesRef.current.get(path);
    if (entry?.kind !== "editing" || entry.conflict?.reason !== "version") return;
    const saved = entry.conflict.draft;
    if (!saved || entry.conflict.currentRevision !== entry.sourceRevision || saved.sourceRevision !== entry.sourceRevision) return;
    set(path, { ...entry, conflict: null, baseline: saved.markdown, version: saved.version });
  }

  async function propose(path: string, indexedRevision?: string) {
    const entry = entriesRef.current.get(path);
    if (editor || !canEdit || entry?.kind !== "editing" || !entry.version || entry.saving || entry.conflict || entry.markdown !== entry.baseline) return;
    await proposals.submit(path, { action: "propose", version: entry.version }, indexedRevision);
  }

  if (denied) return <main id="content" className="content-shell" tabIndex={-1}>
    <h1>Editing unavailable</h1>
    <p role="alert">Check your sign-in, workspace role and GitHub write access before reopening private drafts.</p>
    <a href={"/app/repos/" + encodeURIComponent(repositoryId)}>Return to repository</a>
  </main>;

  return <DraftContext.Provider value={{
    canEdit, editor, entries, newPaths: canEdit ? newPaths : [], newPathsReady: !canEdit || newPathsReady,
    listUnavailable, create, begin, change, save, flagConflict, acceptVersion, proposals, propose, acceptPublication,
  }}>{children}</DraftContext.Provider>;
}
