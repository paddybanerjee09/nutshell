const authorization = {
  github: "https://github.com/login/oauth/authorize",
  google: "https://accounts.google.com/o/oauth2/v2/auth",
};

type Provider = keyof typeof authorization;

function destination(payload: unknown, origin: string, provider: Provider) {
  if (!payload || typeof payload !== "object" || !("url" in payload) || typeof payload.url !== "string" ||
      payload.url.length > 4_096 || /[\s\p{Cc}]/u.test(payload.url)) return null;
  const target = new URL(payload.url);
  if (target.origin + target.pathname !== authorization[provider] || target.username || target.password || target.hash) {
    return null;
  }
  const field = (name: string) => {
    const values = target.searchParams.getAll(name);
    return values.length === 1 ? values[0]! : "";
  };
  if (field("redirect_uri") !== origin + "/api/auth/callback/" + provider || !field("client_id") || !field("state") ||
      (provider === "google" && field("response_type") !== "code") ||
      field("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/u.test(field("code_challenge"))) return null;
  return target.href;
}

export async function requestProvider(origin: string, provider: Provider, send: typeof fetch, sessionRef?: string) {
  const failure = new Error(provider === "github" ? "Couldn’t start GitHub sign-in." : "Couldn’t connect to Google.");
  try {
    const app = new URL(origin);
    if (app.protocol !== "https:" || app.origin !== origin) throw failure;
    const link = sessionRef !== undefined;
    if (link && (provider !== "google" || !/^[A-Za-z0-9_-]{43}$/u.test(sessionRef))) throw failure;
    const body = provider === "google" ? { provider } : {
      provider, callbackURL: origin + "/app",
      errorCallbackURL: origin + "/login?github=unavailable", disableRedirect: true,
    };
    const response = await send(link ? "/api/auth/link-social" : "/api/auth/sign-in/social", {
      method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
      referrerPolicy: "strict-origin", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json", ...(link && { "x-nutshell-session": sessionRef }) },
      body: JSON.stringify(body),
    });
    if (!response.ok || response.redirected) throw failure;
    const url = destination(await response.json(), origin, provider);
    if (url) return url;
  } catch {
    // Show the same recovery path for failed requests and untrusted redirects.
  }
  throw failure;
}
