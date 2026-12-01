import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const WORKSPACE_SRC_DIRS = [
  "packages/contracts/src",
  "packages/core/src",
  "packages/adapter-maestro/src",
  "packages/adapter-vision/src",
  "packages/explorer/src",
  "packages/mcp-server/src",
] as const;

const STALE_GRACE_MS = 2_000;

function findNewestTsMtimeMs(dirPath: string): number {
  let newest = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: string[] = [];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name === "node_modules" || name === "dist" || name === "bundle" || name.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(current, name);
      try {
        const st = statSync(fullPath);
        if (st.isDirectory()) {
          stack.push(fullPath);
        } else if ((name.endsWith(".ts") || name.endsWith(".mts")) && st.mtimeMs > newest) {
          newest = st.mtimeMs;
        }
      } catch {
        // ignore transient file errors
      }
    }
  }
  return newest;
}

/**
 * Checks whether a monorepo checkout's bundled `packages/mcp-server/bundle/index.cjs`
 * is older than any workspace `src/` TypeScript file. Returns a non-blocking warning
 * message when stale, or `null` when up-to-date / running from an installed package.
 */
export function checkBundleFreshnessWarning(options?: {
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
}): string | null {
  const env = options?.env ?? process.env;
  if (env.MOBILE_E2E_SKIP_FRESHNESS_CHECK === "1" || env.CI === "true") {
    return null;
  }

  const repoRoot = options?.repoRoot;
  if (!repoRoot) {
    return null;
  }

  const bundleCjsPath = path.join(repoRoot, "packages/mcp-server/bundle/index.cjs");
  const serverSrcPath = path.join(repoRoot, "packages/mcp-server/src/index.ts");
  if (!existsSync(bundleCjsPath) || !existsSync(serverSrcPath)) {
    return null;
  }

  let bundleMtimeMs = 0;
  try {
    bundleMtimeMs = statSync(bundleCjsPath).mtimeMs;
  } catch {
    return null;
  }

  let newestSrcMtimeMs = 0;
  for (const relDir of WORKSPACE_SRC_DIRS) {
    const absDir = path.join(repoRoot, relDir);
    if (!existsSync(absDir)) continue;
    const dirMtime = findNewestTsMtimeMs(absDir);
    if (dirMtime > newestSrcMtimeMs) {
      newestSrcMtimeMs = dirMtime;
    }
  }

  if (newestSrcMtimeMs > bundleMtimeMs + STALE_GRACE_MS) {
    return "[mobile-e2e-mcp] Warning: bundle/index.cjs is older than workspace src/ changes; run `pnpm --filter @shenyuexin/mobile-e2e-mcp run bundle` (or `pnpm --filter @shenyuexin/mobile-e2e-mcp run dev:watch-bundle`) before distributing or running bundle-backed flows.";
  }
  return null;
}

/** Resolves the monorepo root directory if `startDir` or its parents contain `packages/mcp-server/bundle/index.cjs`. */
export function detectMonorepoRootForFreshness(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i += 1) {
    if (
      existsSync(path.join(current, "packages/mcp-server/src/index.ts")) &&
      existsSync(path.join(current, "packages/mcp-server/bundle/index.cjs"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}
