import { loadConfig, type RuntimeConfig } from "@nutshell/server/config";

export function entryMode(): "local-alpha" | "live" | "unavailable" {
  try {
    return loadConfig().mode;
  } catch {
    return "unavailable";
  }
}

export function emailEnabled(config: RuntimeConfig) {
  return config.mode === "live" && Boolean(config.reviewMail || config.smtp);
}

export function accountEntry() {
  try {
    const config = loadConfig();
    const email = emailEnabled(config);
    return {
      ...(config.mode === "live" && config.enrollment && { enrollment: config.enrollment.mode }),
      email,
      google: config.mode === "live" && Boolean(config.google),
      externalMail: config.mode === "live" && Boolean(config.smtp),
      github: config.mode === "live" && (!email || Boolean(config.githubApp)),
    };
  } catch {
    return { email: false, google: false, externalMail: false, github: false };
  }
}
