import { loadConfig } from "@nutshell/server/config";

export function entryMode(): "local-alpha" | "live" | "unavailable" {
  try {
    return loadConfig().mode;
  } catch {
    return "unavailable";
  }
}

export function accountEntry() {
  try {
    const config = loadConfig();
    const email = config.mode === "live" && Boolean(config.reviewMail);
    return { email, github: config.mode === "live" && (!email || Boolean(config.githubApp)) };
  } catch {
    return { email: false, github: false };
  }
}
