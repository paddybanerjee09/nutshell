import { connectionActionSchema, type ConnectionAction, type ConnectionConfirmation } from "@nutshell/core/workspace-access";

export type Candidate = {
  repositoryId: number; installationId: number; owner: string; name: string;
  reconnect?: ConnectionConfirmation;
};
export type Discovery = { status: "ready"; installationUrl: string; candidates: Candidate[] };
export type ConnectionFailure = "reauthorize" | "denied" | "conflict" | "unavailable" | "unconfirmed";
export type Selection = { repositoryId: string; action: ConnectionAction; sessionRef: string };
type Outcome<T extends "connected" | "disconnected"> = { status: T } | { status: ConnectionFailure };
const discoveryUrl = "/api/github/connections";
const requestOptions = { cache: "no-store", credentials: "same-origin", redirect: "error" } as const;

export function candidateKey(candidate: Candidate) {
  return candidate.installationId + ":" + candidate.repositoryId;
}

function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function validConfirmation(value: ConnectionConfirmation) {
  return positive(value.connectionEpoch) && value.connectionEpoch <= 2_147_483_647 &&
    typeof value.sessionRef === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value.sessionRef);
}

function validCandidate(item: Candidate) {
  return positive(item.repositoryId) && positive(item.installationId) &&
    typeof item.owner === "string" && !!item.owner && typeof item.name === "string" && !!item.name &&
    (item.reconnect === undefined || (!!item.reconnect && validConfirmation(item.reconnect)));
}

function failure(code: number, mutation = false): ConnectionFailure {
  if (code === 401) return "reauthorize";
  if (code === 403 || code === 404) return "denied";
  if (code === 409) return "conflict";
  return mutation ? "unconfirmed" : "unavailable";
}

export async function findConnections(signal: AbortSignal, send = fetch): Promise<Discovery | { status: ConnectionFailure }> {
  try {
    const response = await send(discoveryUrl, { ...requestOptions, signal });
    if (!response.ok) return { status: failure(response.status) };
    const data = await response.json() as Discovery;
    if (data.status === "ready" && typeof data.installationUrl === "string"
      && /^https:\/\/github\.com\/apps\/[a-z\d][a-z\d-]{0,99}\/installations\/new$/u.test(data.installationUrl)
      && Array.isArray(data.candidates) && data.candidates.every(validCandidate)
      && new Set(data.candidates.map(candidateKey)).size === data.candidates.length) return data;
  } catch {
    // Provider details may contain private repository names.
  }
  return { status: "unavailable" };
}

async function post<T extends "connected" | "disconnected">(url: string, body: object, expected: string, result: T,
  signal: AbortSignal, send: typeof fetch, sessionRef?: string): Promise<Outcome<T>> {
  try {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (sessionRef) headers.set("x-nutshell-session", sessionRef);
    const response = await send(url, { ...requestOptions, method: "POST", signal, headers, body: JSON.stringify(body) });
    if (!response.ok) return { status: failure(response.status, true) };
    const data = await response.json() as { status: string; repositoryId: string };
    if (data.status === result && data.repositoryId === expected) return { status: result };
  } catch {
    // The server may have completed a request whose response was lost.
  }
  return { status: "unconfirmed" };
}

export async function connectNew(item: Candidate, signal: AbortSignal, send = fetch): Promise<Outcome<"connected">> {
  if (item.reconnect !== undefined || !validCandidate(item)) return { status: "denied" };
  const { repositoryId, installationId } = item;
  return post(discoveryUrl, { repositoryId, installationId }, String(repositoryId), "connected", signal, send);
}

export async function confirmConnection({ repositoryId, action, sessionRef }: Selection, signal: AbortSignal,
  send = fetch): Promise<Outcome<"connected" | "disconnected">> {
  if (!/^[1-9]\d*$/u.test(repositoryId) || !positive(Number(repositoryId)) || !connectionActionSchema.safeParse(action).success ||
    !validConfirmation({ connectionEpoch: action.connectionEpoch, sessionRef })) return { status: "denied" };
  return post("/api/repos/" + repositoryId + "/connection", action, repositoryId,
    action.action === "disconnect" ? "disconnected" : "connected", signal, send, sessionRef);
}
