import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { isConfiguredSecret, readGitHubAppSettings, type GitHubAppSettings } from "./github-app-settings.ts";
import { hostedOrigin, readEnrollment, type Enrollment } from "./hosted-policy.ts";
import { readSmtpSettings, type SmtpSettings } from "./smtp.ts";

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const modeSchema = z.enum(["local-alpha", "live"]);
const deploymentSchema = z.enum(["local", "hosted"]);
const verifySchema = z.enum(["0", "1"]).optional();
const databaseNames = ["nutshell_alpha", "nutshell_alpha_test"] as const;
const postgresProtocols = new Set(["postgres:", "postgresql:"]);
const databaseNameOptions = new Set(["database", "dbname"]);
const controlCharacters = /\p{Cc}/u;

export const localSetupConnectionTimeout = 15_000;

type Env = Readonly<Record<string, string | undefined>>;
type Deployment = z.infer<typeof deploymentSchema>;

type CommonConfig = {
  origin: string;
  databaseUrl: string;
  authSecret: string;
};

export type LocalAlphaConfig = CommonConfig & {
  mode: "local-alpha";
  deployment: "local";
  testDatabaseUrl: string;
  webhookSecret?: string;
};

export type ReviewMail = { origin: string; captureKey: string; ca: string };

export type LiveConfig = CommonConfig & {
  mode: "live";
  deployment: Deployment;
  enrollment?: Enrollment;
  google?: { clientId: string; clientSecret: string };
} & ({ githubApp: GitHubAppSettings; smtp?: SmtpSettings; reviewMail?: never }
  | { githubApp?: GitHubAppSettings; reviewMail: ReviewMail; smtp?: never });

export type RuntimeConfig = LocalAlphaConfig | LiveConfig;

function readUrl(value: string | undefined, key: string) {
  try {
    if (!value || value.trim() !== value) throw new Error();
    return new URL(value);
  } catch {
    throw new Error(key + " must be an absolute URL.");
  }
}

function readOrigin(value: string | undefined, mode: RuntimeConfig["mode"]) {
  const url = readUrl(value, "NUTSHELL_ORIGIN");
  const permitted = mode === "local-alpha" ? loopback.has(url.hostname) && url.protocol === "http:"
    : url.protocol === "https:" && !controlCharacters.test(value ?? "");
  if (!permitted || url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error(mode === "local-alpha" ? "NUTSHELL_ORIGIN must be a loopback HTTP origin." : "NUTSHELL_ORIGIN must be an HTTPS origin for live mode.");
  }
  return url.origin;
}

export function requireLocalDatabaseUrl(value: string | undefined, key: string, database?: typeof databaseNames[number]) {
  const url = readUrl(value, key);
  const allowedNames = database ? [database] : databaseNames;
  if (
    !loopback.has(url.hostname) || !postgresProtocols.has(url.protocol) ||
    !url.username || !allowedNames.some((name) => url.pathname === "/" + name) || url.search || url.hash
  ) {
    throw new Error(key + " must target a dedicated local PostgreSQL database (" + allowedNames.join(" or ") + ").");
  }
  return url.href;
}

export function requireLiveDatabaseUrl(value: string | undefined, key = "DATABASE_URL") {
  const url = readUrl(value, key);
  const invalid = `${key} must target an explicitly named PostgreSQL database separate from the local alpha databases.`;
  try {
    // node-postgres decodes the pathname as the database name independently from other URI components.
    const name = decodeURI(url.pathname.slice(1));
    const credentials = [decodeURIComponent(url.username), decodeURIComponent(url.password), decodeURIComponent(url.hostname)];
    const invalidOption = Array.from(url.searchParams).some(([option, argument]) =>
      databaseNameOptions.has(option.toLowerCase()) || controlCharacters.test(option) || controlCharacters.test(argument));
    if (!postgresProtocols.has(url.protocol) || !url.hostname || !url.username || !name || url.hash || invalidOption ||
      databaseNames.some((reserved) => reserved === name.toLowerCase()) ||
      [value ?? "", name, ...credentials].some((part) => controlCharacters.test(part))) throw new Error();
  } catch {
    throw new Error(invalid);
  }
  return url.href;
}

function readMode(env: Env) {
  const mode = modeSchema.safeParse(env.NUTSHELL_MODE);
  if (!mode.success) throw new Error("Set NUTSHELL_MODE to local-alpha or live.");
  return mode.data;
}

function readDeployment(env: Env): Deployment {
  const deployment = deploymentSchema.safeParse(env.NUTSHELL_DEPLOYMENT);
  if (!deployment.success) throw new Error("Set NUTSHELL_DEPLOYMENT to local or hosted.");
  return deployment.data;
}

function readVerification(env: Env) {
  const verify = verifySchema.safeParse(env.NUTSHELL_VERIFY);
  if (!verify.success) throw new Error("NUTSHELL_VERIFY must be 0 or 1 when set.");
  return verify.data === "1";
}

function readAuthSecret(env: Env, mode: RuntimeConfig["mode"]) {
  const value = env.BETTER_AUTH_SECRET;
  if (!value || (mode === "live" ? !isConfiguredSecret(value, 32) : value.length < 32 || value.trim() !== value)) {
    throw new Error("Set BETTER_AUTH_SECRET to a randomly generated secret of at least 32 characters.");
  }
  return value;
}

function localConfig(env: Env, deployment: Deployment): LocalAlphaConfig {
  if (deployment !== "local") throw new Error("Local-alpha mode requires a local deployment.");
  const verify = readVerification(env);
  const origin = readOrigin(env.NUTSHELL_ORIGIN, "local-alpha");
  const developmentDatabaseUrl = requireLocalDatabaseUrl(env.DATABASE_URL, "DATABASE_URL", "nutshell_alpha");
  const testDatabaseUrl = requireLocalDatabaseUrl(env.TEST_DATABASE_URL, "TEST_DATABASE_URL", "nutshell_alpha_test");
  const authSecret = readAuthSecret(env, "local-alpha");
  const webhookSecret = env.NUTSHELL_WEBHOOK_SECRET || undefined;
  if (webhookSecret && (webhookSecret.length < 32 || webhookSecret.length > 1024 || webhookSecret.trim() !== webhookSecret)) {
    throw new Error("Set NUTSHELL_WEBHOOK_SECRET to a randomly generated secret of 32 to 1024 characters.");
  }
  return {
    mode: "local-alpha",
    deployment,
    origin,
    databaseUrl: verify ? testDatabaseUrl : developmentDatabaseUrl,
    testDatabaseUrl,
    authSecret,
    webhookSecret,
  };
}

function liveConfig(env: Env, deployment: Deployment): LiveConfig {
  if (readVerification(env)) throw new Error("NUTSHELL_VERIFY cannot enable fixture verification in live mode.");
  if (env.NUTSHELL_ACCOUNT_REVIEW === "1") return accountReviewConfig(env, deployment);
  const origin = readOrigin(env.NUTSHELL_ORIGIN, "live");
  const databaseUrl = requireLiveDatabaseUrl(env.DATABASE_URL);
  if (["/nutshell_account_review", "/nutshell_provider_review"].includes(decodeURI(new URL(databaseUrl).pathname).toLowerCase())) {
    throw new Error("The local account review database cannot be used for GitHub integration.");
  }
  return {
    mode: "live",
    deployment,
    origin,
    databaseUrl,
    authSecret: readAuthSecret(env, "live"),
    githubApp: readGitHubAppSettings(env),
  };
}

// Local mail is for isolated accounts only. A linked
// configuration additionally checks GitHub proof for each repository session.
function accountReviewConfig(env: Env, deployment: Deployment): LiveConfig {
  const origin = readOrigin(env.NUTSHELL_ORIGIN, "live");
  const databaseUrl = requireLiveDatabaseUrl(env.DATABASE_URL);
  const uri = new URL(databaseUrl);
  const authSecret = readAuthSecret(env, "live");
  const captureKey = env.NUTSHELL_REVIEW_CAPTURE_KEY ?? "";
  const ca = env.NUTSHELL_REVIEW_CERT ?? "";
  const linked = env.NUTSHELL_LINKED_REVIEW === "1";
  const external = env.NUTSHELL_PROVIDER_REVIEW === "1";
  const expected = external ? "/nutshell_provider_review" : "/nutshell_account_review";
  if (deployment !== "local" || origin !== "https://127.0.0.1:3443" ||
      uri.hostname !== "127.0.0.1" || uri.pathname !== expected || uri.search ||
      (external && (!linked || uri.port !== "55442" || env.NUTSHELL_REVIEW_CAPTURE_KEY !== undefined)) ||
      (!linked && Object.keys(env).some(key => key.startsWith("GITHUB_APP_") && env[key]))) {
    throw new Error("Account review requires the dedicated loopback database, origin and explicit provider selection.");
  }
  if (!external && (!/^[A-Za-z0-9_-]{32,128}$/u.test(captureKey) || captureKey === authSecret)) {
    throw new Error("Account review requires an independent mail capture key.");
  }
  try {
    const certificate = new X509Certificate(ca);
    if (!certificate.checkIP("127.0.0.1") || certificate.validFromDate.getTime() > Date.now() ||
        certificate.validToDate.getTime() <= Date.now()) throw new Error();
  } catch {
    throw new Error("Account review requires a current loopback TLS certificate.");
  }
  if (external) return { mode: "live", deployment, origin, databaseUrl, authSecret,
    githubApp: readGitHubAppSettings(env), smtp: readSmtpSettings(env) };
  return { mode: "live", deployment, origin, databaseUrl, authSecret,
    githubApp: linked ? readGitHubAppSettings(env) : undefined,
    reviewMail: { origin: "https://127.0.0.1:3444", captureKey, ca } };
}

// Setup can check the shape offline. Only an OAuth round trip proves the client is usable.
export function readGoogleSettings(env: Env) {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !/^[a-zA-Z0-9_.-]{5,240}\.apps\.googleusercontent\.com$/u.test(clientId) ||
      !clientSecret || !/^[a-zA-Z0-9_-]{16,256}$/u.test(clientSecret)) {
    throw new Error("Google sign-in requires both Google OAuth settings.");
  }
  return { clientId, clientSecret };
}

export function loadConfig(env: Env = process.env): RuntimeConfig {
  const mode = readMode(env);
  if (env.NUTSHELL_PROVIDER_REVIEW !== undefined &&
      (env.NUTSHELL_PROVIDER_REVIEW !== "1" || env.NUTSHELL_LINKED_REVIEW !== "1")) {
    throw new Error("External delivery requires explicit linked provider review.");
  }
  if (env.NUTSHELL_LINKED_REVIEW !== undefined && (env.NUTSHELL_LINKED_REVIEW !== "1" || env.NUTSHELL_ACCOUNT_REVIEW !== "1")) {
    throw new Error("Linked review requires explicit account review.");
  }
  if (env.NUTSHELL_ACCOUNT_REVIEW !== undefined && (env.NUTSHELL_ACCOUNT_REVIEW !== "1" || mode !== "live")) {
    throw new Error("Account review requires explicit real-account mode.");
  }
  // Next inlines this non-secret target. Never serve an alpha bundle as the real app or vice versa.
  const webTarget = process.env.NUTSHELL_WEB_TARGET;
  if (webTarget && webTarget !== mode) throw new Error("Rebuild the web app for the selected NUTSHELL_MODE.");
  const deployment = readDeployment(env);
  const builtFor = process.env.NUTSHELL_WEB_DEPLOYMENT;
  if (builtFor && builtFor !== deployment) throw new Error("Rebuild for the selected NUTSHELL_DEPLOYMENT.");
  if (deployment === "local" && (env.NUTSHELL_ENROLLMENT !== undefined || env.NUTSHELL_OWNER_GITHUB_ID !== undefined ||
      URL.parse(env.NUTSHELL_ORIGIN ?? "")?.origin === hostedOrigin)) {
    throw new Error("Hosted enrollment and origin require hosted deployment.");
  }
  if (mode === "local-alpha") return localConfig(env, deployment);
  const config = liveConfig(env, deployment);
  if (deployment === "hosted") config.enrollment = readEnrollment(env);
  if (env.NUTSHELL_HOSTED_MAIL !== undefined) {
    if (deployment !== "hosted" || env.NUTSHELL_HOSTED_MAIL !== "1" || !config.githubApp) {
      throw new Error("Hosted mail requires explicit hosted GitHub configuration.");
    }
    config.smtp = readSmtpSettings(env, config.enrollment?.mode);
  }
  if (env.GOOGLE_CLIENT_ID !== undefined || env.GOOGLE_CLIENT_SECRET !== undefined) {
    const google = readGoogleSettings(env);
    if (!(config.reviewMail || config.smtp) || google.clientSecret === config.authSecret) {
      throw new Error("Google sign-in requires email delivery and a separate OAuth client secret.");
    }
    config.google = google;
  }
  return config;
}

export function loadLocalConfig(env: Env = process.env): LocalAlphaConfig {
  if (readMode(env) !== "local-alpha") throw new Error("This operation requires local-alpha mode.");
  return localConfig(env, readDeployment(env));
}
