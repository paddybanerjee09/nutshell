import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

const config: NextConfig = {
  // Only the explicit local harness needs the synthetic entry and merge controls.
  env: {
    NUTSHELL_WEB_DEPLOYMENT: process.env.NUTSHELL_DEPLOYMENT === "hosted" ? "hosted" : "local",
    NUTSHELL_WEB_TARGET: process.env.NUTSHELL_MODE === "local-alpha" && process.env.NUTSHELL_DEPLOYMENT === "local"
      ? "local-alpha" : "live",
  },
  poweredByHeader: false,
  devIndicators: false,
  transpilePackages: ["@nutshell/server"],
  experimental: process.platform === "win32" ? { cpus: 2 } : undefined,
  turbopack: { root: fileURLToPath(new URL("../../", import.meta.url)) },
};

export default config;
