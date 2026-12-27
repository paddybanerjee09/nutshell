import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createPrivateKey, randomBytes } from "node:crypto";
import { existsSync, lstatSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { parseEnv } from "node:util";

const dir = "/etc/nutshell/";
const template = parseEnv(readFileSync(new URL("hosted.env.example", import.meta.url), "utf8"));
const runtime = dir + "runtime.env";
const migration = dir + "migration.env";
const roles = ["nutshell_app", "nutshell_migrate"];
const secret = () => randomBytes(36).toString("base64");
const valid = (ok) => { if (!ok) throw new Error("Invalid hosted settings."); };

export function databaseUrl(role, password) {
  valid(roles.includes(role) && password.length >= 32 && !/\p{Cc}/u.test(password));
  return `postgresql://${role}:${encodeURIComponent(password)}@127.0.0.1:5432/nutshell_live`;
}

// Restrict systemd EnvironmentFile syntax to a canonical, inert subset.
// Newlines in the PEM are escaped for readGitHubAppSettings. No shell parsing.
export function serialize(vars) {
  return Object.entries(vars).map(([key, value]) => {
    valid(Object.hasOwn(template, key) && /^[\x20-\x7e]+$/u.test(value) && !value.includes("'"));
    return `${key}='${value}'\n`;
  }).join("");
}

function readProtected(path) {
  const file = lstatSync(path);
  valid(file.isFile() && file.uid === 0 && (file.mode & 0o777) === 0o600 && file.size < 65536);
  const contents = readFileSync(path, "utf8");
  const vars = parseEnv(contents);
  valid(serialize(vars) === contents);
  return vars;
}

function save(path, vars) {
  const next = path + "." + randomBytes(8).toString("hex");
  writeFileSync(next, serialize(vars), { mode: 0o600, flag: "wx", flush: true });
  renameSync(next, path);
}

function credentials(url, role) {
  const password = decodeURIComponent(new URL(url).password);
  valid(databaseUrl(role, password) === url);
  return password;
}

export function validate(config, migrate) {
  for (const [key, expected] of Object.entries(template)) {
    if (expected && key !== "NUTSHELL_ENROLLMENT") valid(config[key] === expected);
  }
  valid(Object.keys(migrate).length === 1);
  const passwords = [credentials(config.DATABASE_URL, roles[0]), credentials(migrate.DATABASE_URL, roles[1])];
  valid(["closed", "invited", "public"].includes(config.NUTSHELL_ENROLLMENT));
  valid(/^[1-9][0-9]*$/u.test(config.NUTSHELL_OWNER_GITHUB_ID) && Number.isSafeInteger(Number(config.NUTSHELL_OWNER_GITHUB_ID)));
  valid(/^[1-9][0-9]{0,19}$/u.test(config.GITHUB_APP_ID ?? ""));
  valid(/^(?=.*[A-Za-z])[A-Za-z0-9_.-]{8,128}$/u.test(config.GITHUB_APP_CLIENT_ID ?? ""));
  valid(/^[A-Za-z0-9_.-]{16,1024}$/u.test(config.GITHUB_APP_CLIENT_SECRET ?? ""));
  const key = createPrivateKey(config.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n", "\n"));
  valid(key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 2048);
  valid(/^[^\s]{32,1024}$/u.test(config.GITHUB_APP_WEBHOOK_SECRET ?? ""));
  valid(/^[^\s]{32,1024}$/u.test(config.BETTER_AUTH_SECRET ?? ""));
  valid(/^re_[a-zA-Z0-9_-]{12,}$/u.test(config.SMTP_PASSWORD ?? ""));
  const recipients = config.SMTP_RECIPIENTS.toLowerCase().split(",").map(value => value.trim());
  valid(recipients.length <= 50 && new Set(recipients).size === recipients.length &&
    recipients.every(email => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/u.test(email) && email.length <= 254));
  const secrets = [...passwords, config.GITHUB_APP_CLIENT_SECRET, config.BETTER_AUTH_SECRET,
    config.GITHUB_APP_WEBHOOK_SECRET, config.SMTP_PASSWORD];
  if (config.GOOGLE_CLIENT_ID || config.GOOGLE_CLIENT_SECRET) {
    valid(/^[a-zA-Z0-9_.-]{5,240}\.apps\.googleusercontent\.com$/u.test(config.GOOGLE_CLIENT_ID ?? ""));
    valid(/^[a-zA-Z0-9_-]{16,256}$/u.test(config.GOOGLE_CLIENT_SECRET ?? ""));
    secrets.push(config.GOOGLE_CLIENT_SECRET);
  }
  valid(secrets.length === new Set(secrets).size);
  serialize(config);
  serialize(migrate);
}

function prompt(previous) {
  // manage.sh disables echo before starting this process, including during PEM paste.
  const tty = openSync("/dev/tty", "r");
  const line = () => {
    const buffer = Buffer.alloc(4096);
    const n = readSync(tty, buffer, 0, buffer.length, null);
    valid(n > 0 && buffer[n - 1] === 10);
    return buffer.toString("utf8", 0, n - 1);
  };
  const config = { ...previous };
  process.stderr.write("Hidden input. Enter keeps a prior value. Paste the complete PEM ending with its END line. Enter - for both Google fields to remove Google.\n");
  for (const name of ["NUTSHELL_OWNER_GITHUB_ID", "SMTP_RECIPIENTS", "SMTP_PASSWORD", "GITHUB_APP_ID",
    "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_WEBHOOK_SECRET", "GITHUB_APP_PRIVATE_KEY",
    "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) {
    process.stderr.write(name + (config[name] ? " (set)" : " (unset)") + "\n");
    let value = line();
    if (name === "GITHUB_APP_PRIVATE_KEY" && value) {
      valid(/^-----BEGIN (?:RSA )?PRIVATE KEY-----$/u.test(value));
      while (!value.endsWith("PRIVATE KEY-----") || !value.includes("-----END ")) {
        valid(value.length < 16384);
        value += "\\n" + line();
      }
    }
    if (name.startsWith("GOOGLE_") && value === "-") delete config[name];
    else if (value) config[name] = value;
  }
  return config;
}

function checkLogin(url, role, initialize) {
  const password = credentials(url, role);
  // A detached psql reads both password prompts from a private pipe and sends
  // a SCRAM verifier. No plaintext password in SQL, shell arguments or output.
  if (initialize) {
    execFileSync("runuser", ["-u", "postgres", "--", "setsid", "--wait", "psql", "-Xwq",
      "-d", "postgres", "-p", "5432", "-v", "ON_ERROR_STOP=1", "-c", "\\password " + role],
    { cwd: "/", input: password + "\n" + password + "\n", stdio: "pipe" });
  }
  execFileSync("psql", ["-Xwq", "-h", "127.0.0.1", "-p", "5432", "-d", "nutshell_live", "-U", role,
    "-c", "SELECT 1"], { env: { PATH: process.env.PATH, PGPASSWORD: password, PGCONNECT_TIMEOUT: "5" }, stdio: "pipe" });
}

function settings(operation, mode) {
  valid(process.getuid() === 0 && ["configure", "check", "enrollment"].includes(operation));
  const first = !existsSync(runtime) && !existsSync(migration);
  valid(!first || operation === "configure");
  const migrate = first ? { DATABASE_URL: databaseUrl(roles[1], secret()) } : readProtected(migration);
  let config = first ? { ...template, DATABASE_URL: databaseUrl(roles[0], secret()), BETTER_AUTH_SECRET: secret() } : readProtected(runtime);
  if (first) {
    delete config.GOOGLE_CLIENT_ID;
    delete config.GOOGLE_CLIENT_SECRET;
  }
  if (operation === "configure") config = prompt(config);
  if (operation === "enrollment") config.NUTSHELL_ENROLLMENT = mode;
  validate(config, migrate);
  checkLogin(config.DATABASE_URL, roles[0], first);
  checkLogin(migrate.DATABASE_URL, roles[1], first);
  if (first) save(migration, migrate);
  if (operation !== "check") save(runtime, config);
  process.stdout.write("Hosted settings and database logins valid. Google " + (config.GOOGLE_CLIENT_ID ? "present" : "absent") + ".\n");
}

if (import.meta.main) {
  try {
    settings(...process.argv.slice(2));
  } catch {
    process.stderr.write("Invalid or inaccessible hosted settings. Check the template, roles, root-only permissions and protected TTY.\n");
    process.exitCode = 1;
  }
}
