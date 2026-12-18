import os from "node:os";
import type { NextConfig } from "next";

const PRIVATE_LAN_ORIGINS = [
  "127.0.0.1",
  "[::1]",
  "10.*.*.*",
  "192.168.*.*",
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*.*`),
  "*.local",
];

function normalizeOriginHostname(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (trimmed.includes("://")) {
    try {
      return new URL(trimmed).hostname;
    } catch {
      return trimmed;
    }
  }

  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    return endBracket > 0 ? trimmed.slice(0, endBracket + 1) : trimmed;
  }

  const firstColon = trimmed.indexOf(":");
  if (firstColon !== -1 && trimmed.indexOf(":", firstColon + 1) === -1) {
    return trimmed.slice(0, firstColon);
  }

  return trimmed;
}

function getAllowedDevOrigins(): string[] {
  const origins = new Set<string>(PRIVATE_LAN_ORIGINS);

  try {
    const hostname = os.hostname().trim();
    if (hostname) {
      origins.add(hostname);
      if (!hostname.endsWith(".local")) {
        origins.add(`${hostname}.local`);
      }
    }
  } catch {
    // Ignore hostname lookup errors in restricted environments.
  }

  try {
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        const address = entry?.address?.split("%")[0]?.trim();
        if (!address) continue;
        origins.add(entry.family === "IPv6" ? `[${address}]` : address);
      }
    }
  } catch {
    // Ignore interface lookup errors in restricted environments.
  }

  const extra = process.env.ALLOWED_DEV_ORIGINS;
  if (extra) {
    for (const item of extra.split(",")) {
      const normalized = normalizeOriginHostname(item);
      if (normalized) origins.add(normalized);
    }
  }

  return Array.from(origins);
}

const nextConfig: NextConfig = {
  /* config options here */
  allowedDevOrigins: getAllowedDevOrigins(),
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
