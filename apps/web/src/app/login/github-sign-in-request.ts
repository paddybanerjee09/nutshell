import { requestProvider } from "./provider-request";

export function githubFailure(value: unknown) {
  if (value === "denied") return "GitHub authorization cancelled. No new access was granted.";
  if (value === "unavailable") return "Couldn’t sign in with GitHub. Try again.";
  return null;
}

export function requestGitHubSignIn(origin: string, send: typeof fetch = fetch) {
  return requestProvider(origin, "github", send);
}
