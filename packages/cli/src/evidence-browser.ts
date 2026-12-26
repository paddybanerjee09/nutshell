import type { AgentCapture } from "@nutshell/core/snapshot";

export type BrowserRecipe = { target: string; ready?: string; masks: string[]; excluded: string[] };

const restricted = /(?:^|\/)(?:auth|oauth|callback|login|log-in|sign-in|signin|sign-up|signup|register|password|credentials|secrets|tokens)(?:\/|$)/iu;

export function loopbackOrigin(value: string, tlsOnly = false) {
  if (!/^https?:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}$/u.test(value) ||
      (tlsOnly && !value.startsWith("https:")) || URL.parse(value)?.origin !== value) {
    throw new Error(tlsOnly ? "Set NUTSHELL_ORIGIN to the local HTTPS origin with an explicit port."
      : "Set --target to an explicit loopback origin such as http://127.0.0.1:4173.");
  }
  return value;
}

function denied(path: string, excluded: readonly string[]) {
  const normalized = path.toLowerCase();
  return restricted.test(path) || path.includes("%") || excluded.some(prefix =>
    prefix === "/" || normalized === prefix.toLowerCase() || normalized.startsWith(prefix.toLowerCase() + "/"));
}

export function checkRecipe(recipe: BrowserRecipe, route: string) {
  const target = loopbackOrigin(recipe.target);
  if (new URL(target).port === "3444" || new URL(target + route).pathname !== route ||
      recipe.excluded.some(prefix => !/^\/(?:[A-Za-z0-9_.~-]+(?:\/[A-Za-z0-9_.~-]+)*)?$/u.test(prefix)) ||
      denied(route, recipe.excluded)) {
    throw new Error("Excluded or unsafe capture route. Choose a controlled, unsigned-in page.");
  }
  if (recipe.masks.length > 32 || recipe.excluded.length > 32 ||
      [...recipe.masks, ...(recipe.ready ? [recipe.ready] : [])].some(css =>
        !css.trim() || css.length > 256 || /\p{Cc}|>>/u.test(css))) {
    throw new Error("Use at most 32 masks and exclusions, with plain CSS selectors.");
  }
}

export async function captureBrowser(recipe: BrowserRecipe, capture: AgentCapture) {
  checkRecipe(recipe, capture.route);
  const { firefox } = await import("playwright");
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === "NUTSHELL_AGENT_TOKEN") delete env[key];
  const browser = await firefox.launch({
    headless: true, env, timeout: 30_000,
    firefoxUserPrefs: { "media.peerconnection.enabled": false, "network.dns.disablePrefetch": true,
      "network.predictor.enabled": false, "network.prefetch-next": false },
  }).catch(() => { throw new Error("Firefox is unavailable. Install the matching Playwright Firefox browser or use evidence import."); });
  try {
    const context = await browser.newContext({
      viewport: capture.viewport, deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: "block",
      reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US", colorScheme: "light",
    });
    const url = recipe.target + capture.route;
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const masks = recipe.masks.map(selector => page.locator("css=" + selector));
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", async route => {
      const request = route.request();
      const address = new URL(request.url());
      if (request.method() !== "GET" || address.origin !== recipe.target || address.username || address.password ||
          denied(address.pathname, recipe.excluded) || (request.isNavigationRequest() && request.url() !== url)) {
        return route.abort();
      }
      try {
        // Never allow the browser or request client to follow a redirect to a different target.
        const response = await route.fetch({ maxRedirects: 0, timeout: 10_000 });
        if (response.status() >= 300 && response.status() < 400) return route.abort();
        return route.fulfill({ response });
      } catch {
        return route.abort().catch(() => {});
      }
    });
    await page.clock.setFixedTime(new Date("2024-01-01T12:00:00Z"));
    const response = await page.goto(url, { waitUntil: "load", timeout: 20_000 });
    if (!response?.ok()) throw new Error();
    if (recipe.ready) await page.locator("css=" + recipe.ready).first().waitFor({ state: "visible" });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    for (const mask of masks) if (!await mask.count()) throw new Error();
    const bytes = await page.screenshot({
      animations: "disabled", caret: "hide", type: "png",
      mask: [page.locator("input, textarea, [contenteditable], [data-nutshell-mask]"), ...masks],
    });
    if (page.url() !== url || context.pages().length !== 1) throw new Error();
    return bytes;
  } catch {
    throw new Error("Capture failed. Check the approved page, route, readiness selector and every mask. No image was saved.");
  } finally {
    await browser.close();
  }
}
