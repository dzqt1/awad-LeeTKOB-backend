import { execSync } from "node:child_process";
import { Elysia } from "elysia";

export interface VersionInfo {
  service: string;
  version: string;
  commit: string;
  shortCommit: string;
  tag: string | null;
  startedAt: string;
}

const startedAt = new Date().toISOString();

function resolveCommit(): string {
  const fromEnv =
    process.env.GIT_COMMIT ??
    process.env.RENDER_GIT_COMMIT ??
    process.env.RAILWAY_GIT_COMMIT_SHA ??
    process.env.VERCEL_GIT_COMMIT_SHA ??
    process.env.FLY_IMAGE_REF;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  try {
    return execSync("git rev-parse HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function resolveTag(): string | null {
  if (process.env.GIT_TAG?.trim()) return process.env.GIT_TAG.trim();
  try {
    const out = execSync("git describe --tags --exact-match", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

const cachedCommit = resolveCommit();
const cachedTag = resolveTag();

export function getVersionInfo(overrides?: {
  commit?: string;
  tag?: string | null;
}): VersionInfo {
  const commit = overrides?.commit ?? cachedCommit;
  const tag = overrides?.tag !== undefined ? overrides.tag : cachedTag;
  return {
    service: "leetkob-api",
    version: process.env.npm_package_version ?? "1.0.50",
    commit,
    shortCommit: commit === "unknown" ? "unknown" : commit.slice(0, 7),
    tag,
    startedAt,
  };
}

export const createVersionModule = (overrides?: {
  commit?: string;
  tag?: string | null;
}) => {
  const handler = () => ({
    ...getVersionInfo(overrides),
    uptimeSec: Math.floor(process.uptime()),
  });

  return new Elysia()
    .get("/version", handler)
    .get("/api/v1/version", handler)
    .get("/health", () => ({ status: "ok", ...getVersionInfo(overrides) }));
};
