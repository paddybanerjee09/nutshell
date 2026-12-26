import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { candidateKey, confirmConnection, connectNew, findConnections, type Selection } from "./connection-request";
import { ConnectionProblem, ConnectionReview } from "./repository-connection";

const signal = new AbortController().signal;
const candidate = { repositoryId: 71, installationId: 31, owner: "orchard", name: "project" };
const sessionRef = "b".repeat(43);
const reconnect = { connectionEpoch: 5, sessionRef };
const ready = { status: "ready", candidates: [{ ...candidate, reconnect }], installationUrl: "https://github.com/apps/project/installations/new" };
const selection: Selection = { repositoryId: "71", sessionRef, action: { action: "reconnect", connectionEpoch: 5, installationId: 31 } };
const removal: Selection = { repositoryId: "71", sessionRef, action: { action: "disconnect", connectionEpoch: 4 } };

describe("repository connection lifecycle", () => {
  it("preserves the installation picker and prevents inactive connections from using the initial connect route", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(Response.json({ status: "connected", repositoryId: "71" }));
    expect(await findConnections(signal, request)).toEqual(ready);
    expect(candidateKey(candidate)).toBe("31:71");
    expect(await connectNew({ ...candidate, reconnect }, signal, request)).toEqual({ status: "denied" });
    expect(request).toHaveBeenCalledOnce();
    expect(await connectNew(candidate, signal, request)).toEqual({ status: "connected" });
    expect(request).toHaveBeenLastCalledWith("/api/github/connections", expect.objectContaining({
      method: "POST", body: JSON.stringify({ repositoryId: 71, installationId: 31 }),
    }));
  });

  it("withholds a malformed, ambiguous or untrusted picker instead of treating a missing confirmation as permission", async () => {
    for (const response of [
      { ...ready, installationUrl: "https://github.com@other.invalid/apps/project/installations/new" },
      { ...ready, candidates: [candidate, ...ready.candidates] },
      { ...ready, candidates: [{ ...candidate, reconnect: { ...reconnect, connectionEpoch: 0 } }] },
      { ...ready, candidates: [{ ...candidate, reconnect: null }] },
    ]) expect(await findConnections(signal, async () => Response.json(response))).toEqual({ status: "unavailable" });
  });

  it("binds both confirmed actions to the selected connection, previous version and original session", async () => {
    for (const [change, status] of [[selection, "connected"], [removal, "disconnected"]] as const) {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status, repositoryId: "71" }));
      expect(await confirmConnection(change, signal, request)).toEqual({ status });
      expect(request).toHaveBeenCalledWith("/api/repos/71/connection", expect.objectContaining({
        method: "POST", signal, credentials: "same-origin", redirect: "error", cache: "no-store",
        body: JSON.stringify(change.action),
      }));
      expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("x-nutshell-session")).toBe(sessionRef);
      expect(await confirmConnection({ ...change, sessionRef: "" }, signal, request)).toEqual({ status: "denied" });
      expect(request).toHaveBeenCalledOnce();
    }
  });

  it("requires fresh discovery or sign-in after denial, conflict, provider failure or an uncertain outcome", async () => {
    for (const [code, status] of [[401, "reauthorize"], [403, "denied"], [404, "denied"], [409, "conflict"], [503, "unconfirmed"]] as const) {
      expect(await confirmConnection(selection, signal, async () => new Response("private detail", { status: code }))).toEqual({ status });
    }
    expect(await confirmConnection(selection, signal, async () => Response.json({ status: "connected", repositoryId: "72" })))
      .toEqual({ status: "unconfirmed" });
    expect(await findConnections(signal, async () => new Response("private", { status: 401 }))).toEqual({ status: "reauthorize" });
    expect(renderToStaticMarkup(<ConnectionProblem failure="reauthorize" />)).toContain("Renew GitHub authorization");
  });

  it("explains retained records, administrator checks and invite requirements before either action", () => {
    const render = (change: Selection) => renderToStaticMarkup(<ConnectionReview repositoryName="orchard/project"
      selection={change} cancel={vi.fn()} failed={vi.fn()} />);
    const disconnect = render(removal);
    const restore = render(selection);
    for (const html of [disconnect, restore]) {
      expect(html).toContain("orchard/project");
      expect(html).toContain("same linked Nutshell Owner");
      expect(html).toContain("Transferred repositories cannot be reconnected");
      expect(html).toContain("GitHub repository and App installation stay unchanged");
      expect(html).toContain("Cancel");
      expect(html).not.toContain(sessionRef);
    }
    expect(disconnect).toContain("Confirm disconnection");
    expect(disconnect).toContain("Connection version 4");
    expect(restore).toContain("Confirm reconnection");
    expect(restore).toContain("Connection version 5");
    expect(restore).toContain("remain inaccessible");
    expect(restore).toContain("invite teammates again");
  });
});
