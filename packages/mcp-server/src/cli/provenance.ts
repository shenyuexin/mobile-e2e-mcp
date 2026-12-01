import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

export interface GitProvenance {
  worktree: string;
  worktreeSlug: string;
  branch: string | null;
  commitSha: string | null;
  dirty: boolean | null;
}

function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function sanitizeGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  delete env.GIT_QUARANTINE_PATH;
  return env;
}

function runGit(repoRoot: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      env: sanitizeGitEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Resolves the shared main repository root across linked git worktrees via `--git-common-dir`.
 * Falls back to resolved `cwd` outside git repositories.
 */
export function resolveCommonRepoRoot(cwd: string = process.cwd()): string {
  const absRoot = path.resolve(cwd);
  const rawCommonDir = runGit(absRoot, ["rev-parse", "--git-common-dir"]);
  if (!rawCommonDir) {
    return absRoot;
  }
  const resolvedCommonDir = path.isAbsolute(rawCommonDir)
    ? safeRealpath(rawCommonDir)
    : safeRealpath(path.resolve(absRoot, rawCommonDir));
  if (path.basename(resolvedCommonDir) === ".git") {
    return path.dirname(resolvedCommonDir);
  }
  return absRoot;
}

/**
 * Maps a worktree directory into a compact collision-resistant slug (`main`, `wt1`, `wt2`, ...).
 */
export function resolveWorktreeSlug(cwd: string = process.cwd()): string {
  const absRoot = safeRealpath(cwd);
  const commonRoot = safeRealpath(resolveCommonRepoRoot(absRoot));
  if (absRoot === commonRoot) {
    return "main";
  }
  const base = path.basename(absRoot);
  const numbered = base.match(/worktree[-_]?(\d+)$/i);
  if (numbered?.[1]) {
    return `wt${numbered[1]}`;
  }
  if (/worktree$/i.test(base)) {
    return "wt1";
  }
  const sanitized = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return sanitized || "wt";
}

/**
 * Collects lightweight git provenance metadata for E2E reports and failure packets.
 */
export function collectGitProvenance(cwd: string = process.cwd()): GitProvenance {
  const absRoot = path.resolve(cwd);
  const worktree = path.basename(absRoot);
  const worktreeSlug = resolveWorktreeSlug(absRoot);
  const branch = runGit(absRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const commitSha = runGit(absRoot, ["rev-parse", "--short", "HEAD"]);
  const dirtyRaw = runGit(absRoot, ["status", "--porcelain", "--untracked-files=no"]);
  const dirty = dirtyRaw === null ? null : dirtyRaw.length > 0;
  return {
    worktree,
    worktreeSlug,
    branch,
    commitSha,
    dirty,
  };
}

/**
 * Resolves artifact root directory: main git common root when `--shared-artifacts` or
 * `MOBILE_E2E_SHARED_ARTIFACTS=1` is active, otherwise the worktree `cwd`.
 */
export function resolveArtifactBaseDir(
  cwd: string = process.cwd(),
  sharedArtifacts: boolean = false,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const envEnabled =
    env.MOBILE_E2E_SHARED_ARTIFACTS?.trim().toLowerCase() === "1" ||
    env.MOBILE_E2E_SHARED_ARTIFACTS?.trim().toLowerCase() === "true";
  if (sharedArtifacts || envEnabled) {
    return resolveCommonRepoRoot(cwd);
  }
  return path.resolve(cwd);
}
