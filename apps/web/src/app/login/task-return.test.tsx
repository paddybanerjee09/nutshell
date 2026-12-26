import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WorkspacePage from "../app/repos/[repositoryId]/workspace/page";
import { clearTaskReturn, consumeTaskReturn, rememberTaskReturn, taskReturnPath } from "./task-return";
import { TaskReturnLink } from "./task-return-link";

const services = vi.hoisted(() => ({
  getSession: vi.fn(), getIdentityStatus: vi.fn(), readRepository: vi.fn(), readGitHubWorkspace: vi.fn(),
  readFixtureSnapshot: vi.fn(), loadConfig: vi.fn(),
}));
vi.mock("@nutshell/server/config", () => services);
vi.mock("@nutshell/server/runtime", () => services);
vi.mock("@nutshell/server/fixture-sync", () => services);
vi.mock("@nutshell/server/fixture-drafts", () => ({ canEditFixtureMarkdown: vi.fn() }));
vi.mock("../brand", () => ({ SiteHeader: () => null, BrandArtwork: () => null }));
vi.mock("../app/repos/[repositoryId]/workspace/workspace-shell", () => ({ WorkspaceShell: () => <div>Private workspace</div> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); }, useRouter: () => ({}) }));

const repositoryId = "8123";
const taskId = "eead16c3-5ecc-42b0-be25-ac726cbf62fa";
const destination = "/app/repos/8123/workspace?task=" + taskId;
const invalid = [
  ["0", taskId], ["08123", taskId], ["9007199254740992", taskId], ["../other", taskId],
  ["//other.example", taskId], [repositoryId, taskId.replace("-42b0-", "-12b0-")],
  [repositoryId, taskId + "&return=https://other.example"], [repositoryId, taskId + "#fragment"],
] as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("task sign-in prompt", () => {
  const page = (query: Record<string, string | string[] | undefined> = { task: taskId }, id = repositoryId) =>
    WorkspacePage({ params: Promise.resolve({ repositoryId: id }), searchParams: Promise.resolve(query) });

  beforeEach(() => {
    vi.resetAllMocks();
    services.loadConfig.mockReturnValue({ mode: "live", reviewMail: {}, githubApp: {} });
    services.readGitHubWorkspace.mockResolvedValue(null);
  });

  it.each(["reviewMail", "smtp"])("offers a same-tab choice for %s without disclosing identity or requesting the repository", async transport => {
    services.loadConfig.mockReturnValue({ mode: "live", [transport]: {}, githubApp: {} });
    services.getIdentityStatus.mockResolvedValueOnce(null).mockResolvedValueOnce({
      name: "Private name", email: "private@example.test", linked: true, verified: false,
    });
    const login = renderToStaticMarkup(await page());
    const confirm = renderToStaticMarkup(await page());
    expect(login).toContain('href="/login"');
    expect(login).toContain("Sign in to Nutshell");
    expect(confirm).toContain('href="/app"');
    expect(confirm).toContain("Confirm GitHub access");
    for (const markup of [login, confirm]) {
      expect(markup).toContain('referrerPolicy="no-referrer"');
      expect(markup).not.toMatch(/Private|example\.test|\?task=|8123|eead16c3/u);
    }
    expect(services.readGitHubWorkspace).not.toHaveBeenCalled();
    expect(services.readFixtureSnapshot).not.toHaveBeenCalled();
  });

  it("keeps provider denial and identity lookup failure private", async () => {
    services.getIdentityStatus.mockResolvedValueOnce({ linked: true, verified: true })
      .mockRejectedValueOnce(new Error("Private failure"));
    await expect(page()).rejects.toThrow("not-found");
    await expect(page()).rejects.toThrow("not-found");
    expect(services.readGitHubWorkspace).toHaveBeenCalledOnce();
  });

  it("never offers a task return for malformed or mixed targets, fixtures or other account modes", async () => {
    for (const [id, task] of invalid) await expect(page({ task }, id)).rejects.toThrow("not-found");
    for (const query of [{}, { task: [taskId, taskId] }, { task: taskId, history: "change" }, { task: taskId, next: "/other" }]) {
      await expect(page(query)).rejects.toThrow("not-found");
    }
    for (const config of [{ mode: "live" }, { mode: "live", reviewMail: {} }, { mode: "live", smtp: {} }, { mode: "local-alpha" }]) {
      services.loadConfig.mockReturnValue(config);
      await expect(page()).rejects.toThrow("not-found");
    }
    expect(services.getIdentityStatus).not.toHaveBeenCalled();
    expect(services.readFixtureSnapshot).toHaveBeenCalledOnce();
  });
});

describe("one-use task return", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    store.clear();
    vi.stubGlobal("window", { sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    } });
  });

  it("stores only IDs and expiry on an explicit same-tab click and consumes once", () => {
    const link = TaskReturnLink({ repositoryId, taskId, signedIn: false });
    const { onClick } = link.props as { onClick: (event: Partial<MouseEvent>) => void };
    onClick({ button: 0, ctrlKey: true });
    onClick({ button: 1 });
    expect(store.size).toBe(0);
    onClick({ button: 0 });
    expect(store.size).toBe(1);
    expect(JSON.parse([...store.values()][0]!)).toEqual({ repositoryId, taskId, expiresAt: Date.now() + 600_000 });
    expect(consumeTaskReturn()).toBe(destination);
    expect(consumeTaskReturn()).toBeNull();
  });

  it("discards expired destinations, explicit cancellation and malformed replacements", () => {
    rememberTaskReturn(repositoryId, taskId);
    vi.setSystemTime(Date.now() + 600_000);
    expect(consumeTaskReturn()).toBeNull();
    rememberTaskReturn(repositoryId, taskId);
    clearTaskReturn();
    expect(consumeTaskReturn()).toBeNull();
    for (const [id, task] of invalid) {
      expect(taskReturnPath(id, task)).toBeNull();
      rememberTaskReturn(repositoryId, taskId);
      rememberTaskReturn(id, task);
      expect(consumeTaskReturn()).toBeNull();
    }
  });

  it("validates stored data again and never redirects from untrusted storage", () => {
    rememberTaskReturn(repositoryId, taskId);
    const key = [...store.keys()][0]!;
    const valid = { repositoryId, taskId, expiresAt: Date.now() + 10_000 };
    for (const value of ["{", "x".repeat(257), "null", JSON.stringify({ ...valid, url: "https://other.example" }),
      JSON.stringify({ ...valid, expiresAt: Date.now() + 600_001 }), JSON.stringify({ ...valid, taskId: [taskId] }),
      ...invalid.map(([repositoryId, taskId]) => JSON.stringify({ ...valid, repositoryId, taskId }))]) {
      store.set(key, value);
      expect(consumeTaskReturn()).toBeNull();
      expect(store.size).toBe(0);
    }
    vi.stubGlobal("window", { get sessionStorage() { throw new Error("Unavailable"); } });
    rememberTaskReturn(repositoryId, taskId);
    expect(consumeTaskReturn()).toBeNull();
    clearTaskReturn();
  });
});
