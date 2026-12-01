import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { collectGitProvenance, resolveArtifactBaseDir, type GitProvenance } from "./provenance.js";

export interface PruneCliOptions {
  artifactsDirs: string[];
  keepLast?: number;
  maxAgeDays?: number;
  dryRun: boolean;
  list: boolean;
  warnOverMb?: number;
  freezeSourceDir?: string;
  freezeVersion?: string;
  freezeDestRoot?: string;
  force: boolean;
  allowFailed: boolean;
  sharedArtifacts: boolean;
  json: boolean;
  help: boolean;
  error?: string;
}

export interface ArtifactInventoryEntry {
  path: string;
  name: string;
  kind: "directory" | "file";
  mtimeIso: string;
  sizeBytes: number;
  protected: boolean;
  overallStatus?: string;
  provenance?: GitProvenance;
}

export interface ArtifactInventoryReport {
  directoriesChecked: string[];
  totalEntries: number;
  totalBytes: number;
  warnOverMb?: number;
  diskWarning?: string;
  entries: ArtifactInventoryEntry[];
}

export interface FrozenReleaseBaselineResult {
  version: string;
  sourceDir: string;
  destDir: string;
  metadata: {
    schemaVersion: 1;
    version: string;
    frozenAt: string;
    sourceDir: string;
    destDir: string;
    passed: boolean | null;
    targets: string[];
    provenance: GitProvenance | null;
  };
}

export interface PrunedItemEntry {
  path: string;
  name: string;
  kind: "directory" | "file";
  mtimeIso: string;
  sizeBytes: number;
  action: "kept" | "pruned" | "would_prune";
  reason: string;
}

export interface PruneExecutionReport {
  dryRun: boolean;
  keepLast: number;
  maxAgeDays?: number;
  scanned: number;
  kept: number;
  pruned: number;
  reclaimedBytes: number;
  directoriesChecked: string[];
  entries: PrunedItemEntry[];
}

const DEFAULT_KEEP_LAST = 5;
const PROTECTED_NAME_PATTERNS = [
  /baseline/i,
  /^config\.(json|ya?ml)$/i,
  /^\./,
  /^e2e-curated$/i,
  /^curated$/i,
  /^media-assets$/i,
  /^release-baselines$/i,
];

export function printPruneHelp(): void {
  console.log(`Usage: mobile-e2e-mcp prune [options]

Manage E2E verification, capture, audit, and explorer artifact lifecycles:
prune old runs, inventory disk usage (--list), or freeze release baselines (--freeze).

Options:
  --artifacts-dir <dir>   Target directory to inspect/prune (repeatable; default: "artifacts")
  --shared-artifacts      Resolve relative paths from main git common root across worktrees
  --list                  Inventory runs, disk usage, status, and git provenance without deleting
  --warn-over-mb <mb>     Emit a disk-usage warning when inventory total exceeds N MB
  --freeze <runDir>       Copy a verified run into a protected release-baselines directory
  --version <semver>      Semver tag for --freeze (e.g. 1.2.3 or v1.2.3)
  --dest <dir>            Destination root for --freeze (default: <base>/output/release-baselines)
  --force                 Overwrite an existing frozen baseline version
  --allow-failed          Allow freezing a failed run (refused by default)
  --keep-last <n>         Keep at least N newest entries per directory (default: ${DEFAULT_KEEP_LAST}, or 0 with --max-age-days alone)
  --max-age-days <days>   Prune entries older than N days (respects --keep-last)
  --dry-run               Preview entries to delete without removing anything
  --json                  Print machine-readable JSON summary
  --help, -h              Show this help message

Protected entries (dotfiles, *baseline*, e2e-curated, media-assets, release-baselines, config.yaml/json) are never pruned.`);
}

export function parsePruneArgs(argv: string[]): PruneCliOptions {
  const artifactsDirs: string[] = [];
  let keepLast: number | undefined;
  let maxAgeDays: number | undefined;
  let warnOverMb: number | undefined;
  let freezeSourceDir: string | undefined;
  let freezeVersion: string | undefined;
  let freezeDestRoot: string | undefined;
  let dryRun = false;
  let list = false;
  let force = false;
  let allowFailed = false;
  let sharedArtifacts = false;
  let json = false;
  let help = false;

  const baseState = () => ({
    artifactsDirs,
    dryRun,
    list,
    force,
    allowFailed,
    sharedArtifacts,
    json,
    help,
  });

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--list") {
      list = true;
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg === "--allow-failed") {
      allowFailed = true;
      continue;
    }
    if (arg === "--shared-artifacts") {
      sharedArtifacts = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--artifacts-dir" || arg === "--dir") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        return { ...baseState(), error: `${arg} requires a directory path.` };
      }
      artifactsDirs.push(next);
      i += 1;
      continue;
    }
    if (arg === "--freeze") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        return { ...baseState(), error: `--freeze requires a source run directory.` };
      }
      freezeSourceDir = next;
      i += 1;
      continue;
    }
    if (arg === "--version") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        return { ...baseState(), error: `--version requires a semver string.` };
      }
      freezeVersion = next;
      i += 1;
      continue;
    }
    if (arg === "--dest") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        return { ...baseState(), error: `--dest requires a destination directory.` };
      }
      freezeDestRoot = next;
      i += 1;
      continue;
    }
    if (arg === "--warn-over-mb") {
      const next = argv[i + 1];
      const parsed = next !== undefined ? Number(next) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ...baseState(), error: `--warn-over-mb requires a positive number.` };
      }
      warnOverMb = parsed;
      i += 1;
      continue;
    }
    if (arg === "--keep-last") {
      const next = argv[i + 1];
      const parsed = next !== undefined ? Number(next) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed < 0) {
        return { ...baseState(), error: `--keep-last requires a non-negative integer.` };
      }
      keepLast = parsed;
      i += 1;
      continue;
    }
    if (arg === "--max-age-days") {
      const next = argv[i + 1];
      const parsed = next !== undefined ? Number(next) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed < 0) {
        return { ...baseState(), error: `--max-age-days requires a non-negative number.` };
      }
      maxAgeDays = parsed;
      i += 1;
      continue;
    }
    return {
      ...baseState(),
      error: `Unknown option "${arg}". Run "mobile-e2e-mcp prune --help" for usage.`,
    };
  }

  return {
    artifactsDirs: artifactsDirs.length > 0 ? artifactsDirs : ["artifacts"],
    ...(keepLast !== undefined ? { keepLast } : {}),
    ...(maxAgeDays !== undefined ? { maxAgeDays } : {}),
    ...(warnOverMb !== undefined ? { warnOverMb } : {}),
    ...(freezeSourceDir !== undefined ? { freezeSourceDir } : {}),
    ...(freezeVersion !== undefined ? { freezeVersion } : {}),
    ...(freezeDestRoot !== undefined ? { freezeDestRoot } : {}),
    dryRun,
    list,
    force,
    allowFailed,
    sharedArtifacts,
    json,
    help,
  };
}

function measureEntrySizeBytes(absPath: string): number {
  try {
    const st = statSync(absPath);
    if (!st.isDirectory()) {
      return st.size;
    }
    let total = 0;
    const queue = [absPath];
    while (queue.length > 0) {
      const current = queue.pop()!;
      let children: string[] = [];
      try {
        children = readdirSync(current);
      } catch {
        continue;
      }
      for (const child of children) {
        const childPath = path.join(current, child);
        try {
          const childStat = statSync(childPath);
          if (childStat.isDirectory()) {
            queue.push(childPath);
          } else {
            total += childStat.size;
          }
        } catch {
          // ignore transient files
        }
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function isProtectedArtifactName(name: string): boolean {
  return PROTECTED_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * Prunes artifact subdirectories/files under target directories according to
 * `keepLast` and `maxAgeDays` policies. Never touches protected baselines or configs.
 */
export function runPruneArtifacts(params: {
  cwd: string;
  artifactsDirs: string[];
  keepLast?: number;
  maxAgeDays?: number;
  dryRun: boolean;
  nowMs?: number;
}): PruneExecutionReport {
  const nowMs = params.nowMs ?? Date.now();
  const effectiveKeepLast =
    params.keepLast !== undefined
      ? params.keepLast
      : params.maxAgeDays !== undefined
        ? 0
        : DEFAULT_KEEP_LAST;
  const maxAgeMs =
    params.maxAgeDays !== undefined ? params.maxAgeDays * 24 * 60 * 60 * 1000 : undefined;

  const entries: PrunedItemEntry[] = [];
  const directoriesChecked: string[] = [];
  let kept = 0;
  let pruned = 0;
  let reclaimedBytes = 0;

  for (const rawDir of params.artifactsDirs) {
    const absDir = path.resolve(params.cwd, rawDir);
    if (absDir === "/" || absDir === path.resolve(params.cwd) || absDir === process.env.HOME) {
      throw new Error(`Refusing to prune protected root directory "${absDir}".`);
    }
    directoriesChecked.push(rawDir);
    if (!existsSync(absDir)) {
      continue;
    }
    const dirStat = statSync(absDir);
    if (!dirStat.isDirectory()) {
      continue;
    }

    const candidates = readdirSync(absDir, { withFileTypes: true })
      .filter((dirent) => !isProtectedArtifactName(dirent.name))
      .map((dirent) => {
        const itemPath = path.join(absDir, dirent.name);
        const itemStat = statSync(itemPath);
        return {
          name: dirent.name,
          absPath: itemPath,
          relPath: path.relative(params.cwd, itemPath).split(path.sep).join("/") || dirent.name,
          kind: (dirent.isDirectory() ? "directory" : "file") as "directory" | "file",
          mtimeMs: itemStat.mtimeMs,
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index]!;
      const ageMs = Math.max(0, nowMs - candidate.mtimeMs);
      const protectedByKeepLast = index < effectiveKeepLast;
      const matchesAgeLimit = maxAgeMs === undefined || ageMs > maxAgeMs;
      const shouldPrune = !protectedByKeepLast && matchesAgeLimit;
      const sizeBytes = shouldPrune ? measureEntrySizeBytes(candidate.absPath) : 0;

      if (!shouldPrune) {
        kept += 1;
        entries.push({
          path: candidate.relPath,
          name: candidate.name,
          kind: candidate.kind,
          mtimeIso: new Date(candidate.mtimeMs).toISOString(),
          sizeBytes: 0,
          action: "kept",
          reason: protectedByKeepLast
            ? `within keep-last=${effectiveKeepLast}`
            : `newer than max-age-days=${params.maxAgeDays}`,
        });
        continue;
      }

      if (!params.dryRun) {
        rmSync(candidate.absPath, { recursive: true, force: true });
      }
      pruned += 1;
      reclaimedBytes += sizeBytes;
      entries.push({
        path: candidate.relPath,
        name: candidate.name,
        kind: candidate.kind,
        mtimeIso: new Date(candidate.mtimeMs).toISOString(),
        sizeBytes,
        action: params.dryRun ? "would_prune" : "pruned",
        reason:
          maxAgeMs !== undefined
            ? `older than ${params.maxAgeDays}d and beyond keep-last=${effectiveKeepLast}`
            : `beyond keep-last=${effectiveKeepLast}`,
      });
    }
  }

  return {
    dryRun: params.dryRun,
    keepLast: effectiveKeepLast,
    ...(params.maxAgeDays !== undefined ? { maxAgeDays: params.maxAgeDays } : {}),
    scanned: entries.length,
    kept,
    pruned,
    reclaimedBytes,
    directoriesChecked,
    entries,
  };
}

/** Normalizes a semver version string into canonical `vX.Y.Z` tag format. */
export function normalizeReleaseVersionTag(rawVersion: string): string {
  const trimmed = String(rawVersion ?? "").trim();
  const normalized = trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
  if (!/^v\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(normalized)) {
    throw new Error(`Invalid release version "${rawVersion}". Expected semver like 1.2.3 or v1.2.3.`);
  }
  return normalized;
}

function readJsonOptional(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Inventories artifact directories, reporting entry sizes, protected status, run status,
 * git provenance, and optional disk-usage warnings without deleting anything.
 */
export function listArtifactInventory(params: {
  cwd: string;
  artifactsDirs: string[];
  warnOverMb?: number;
  sharedArtifacts?: boolean;
}): ArtifactInventoryReport {
  const baseCwd = resolveArtifactBaseDir(params.cwd, params.sharedArtifacts ?? false);
  const directoriesChecked: string[] = [];
  const entries: ArtifactInventoryEntry[] = [];
  let totalBytes = 0;

  for (const rawDir of params.artifactsDirs) {
    const absDir = path.resolve(baseCwd, rawDir);
    directoriesChecked.push(rawDir);
    if (!existsSync(absDir)) continue;
    const st = statSync(absDir);
    if (!st.isDirectory()) continue;

    for (const dirent of readdirSync(absDir, { withFileTypes: true })) {
      const itemPath = path.join(absDir, dirent.name);
      const itemStat = statSync(itemPath);
      const sizeBytes = measureEntrySizeBytes(itemPath);
      totalBytes += sizeBytes;
      const isDir = dirent.isDirectory();
      const summaryDoc = isDir
        ? readJsonOptional(path.join(itemPath, "summary.json")) ??
          readJsonOptional(path.join(itemPath, "matrix-summary.json")) ??
          readJsonOptional(path.join(itemPath, "ax-audit.json"))
        : null;
      const rawStatus =
        typeof summaryDoc?.overallStatus === "string"
          ? summaryDoc.overallStatus
          : typeof summaryDoc?.passed === "boolean"
            ? summaryDoc.passed
              ? "passed"
              : "failed"
            : undefined;
      const provenance =
        summaryDoc?.provenance && typeof summaryDoc.provenance === "object"
          ? (summaryDoc.provenance as GitProvenance)
          : undefined;
      entries.push({
        path: path.relative(baseCwd, itemPath).split(path.sep).join("/") || dirent.name,
        name: dirent.name,
        kind: isDir ? "directory" : "file",
        mtimeIso: new Date(itemStat.mtimeMs).toISOString(),
        sizeBytes,
        protected: isProtectedArtifactName(dirent.name),
        ...(rawStatus ? { overallStatus: rawStatus } : {}),
        ...(provenance ? { provenance } : {}),
      });
    }
  }

  entries.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso) || a.name.localeCompare(b.name));
  const totalMb = totalBytes / (1024 * 1024);
  const diskWarning =
    params.warnOverMb !== undefined && totalMb > params.warnOverMb
      ? `Artifact inventory (${totalMb.toFixed(2)} MB) exceeded threshold (${params.warnOverMb} MB). Run 'mobile-e2e-mcp prune' to reclaim space.`
      : undefined;

  return {
    directoriesChecked,
    totalEntries: entries.length,
    totalBytes,
    ...(params.warnOverMb !== undefined ? { warnOverMb: params.warnOverMb } : {}),
    ...(diskWarning ? { diskWarning } : {}),
    entries,
  };
}

/**
 * Freezes a verified run directory into a protected `release-baselines/<version>` snapshot
 * with `release-baseline.json` metadata and git provenance.
 */
export function freezeReleaseBaseline(params: {
  cwd: string;
  sourceRunDir: string;
  version: string;
  destRoot?: string;
  force?: boolean;
  allowFailed?: boolean;
  sharedArtifacts?: boolean;
}): FrozenReleaseBaselineResult {
  const baseCwd = resolveArtifactBaseDir(params.cwd, params.sharedArtifacts ?? false);
  const version = normalizeReleaseVersionTag(params.version);
  const sourceDir = path.resolve(baseCwd, params.sourceRunDir);
  if (!existsSync(sourceDir)) {
    throw new Error(`Source run directory not found: ${sourceDir}`);
  }
  const summaryDoc =
    readJsonOptional(path.join(sourceDir, "summary.json")) ??
    readJsonOptional(path.join(sourceDir, "matrix-summary.json")) ??
    readJsonOptional(path.join(sourceDir, "ax-audit.json"));
  const passed: boolean | null =
    typeof summaryDoc?.overallStatus === "string"
      ? summaryDoc.overallStatus === "passed"
      : typeof summaryDoc?.passed === "boolean"
        ? summaryDoc.passed
        : null;
  if (passed === false && !params.allowFailed) {
    throw new Error(
      `Refusing to freeze failed run "${sourceDir}". Pass --allow-failed to override.`,
    );
  }

  const destRoot = params.destRoot
    ? path.resolve(baseCwd, params.destRoot)
    : path.join(baseCwd, "output", "release-baselines");
  const destDir = path.join(destRoot, version);
  if (existsSync(destDir)) {
    if (!params.force) {
      throw new Error(
        `Release baseline "${version}" already exists at "${destDir}". Pass --force to overwrite.`,
      );
    }
    rmSync(destDir, { recursive: true, force: true });
  }

  mkdirSync(destRoot, { recursive: true });
  cpSync(sourceDir, destDir, { recursive: true });

  const targets: string[] = [];
  if (summaryDoc?.matrix && typeof summaryDoc.matrix === "object") {
    const rawTargets = (summaryDoc.matrix as { targets?: Array<{ label?: string }> }).targets;
    for (const item of rawTargets ?? []) {
      if (item?.label) targets.push(item.label);
    }
  } else if (typeof summaryDoc?.platform === "string") {
    targets.push(summaryDoc.platform);
  }

  const provenance =
    summaryDoc?.provenance && typeof summaryDoc.provenance === "object"
      ? (summaryDoc.provenance as GitProvenance)
      : collectGitProvenance(params.cwd);

  const metadata = {
    schemaVersion: 1 as const,
    version,
    frozenAt: new Date().toISOString(),
    sourceDir: path.relative(baseCwd, sourceDir).split(path.sep).join("/") || sourceDir,
    destDir: path.relative(baseCwd, destDir).split(path.sep).join("/") || destDir,
    passed,
    targets,
    provenance: provenance ?? null,
  };
  writeFileSync(
    path.join(destDir, "release-baseline.json"),
    `${JSON.stringify(metadata, null, 2)}\n`,
    "utf-8",
  );
  return { version, sourceDir, destDir, metadata };
}

export async function executePrune(argv: string[], cwd: string = process.cwd()): Promise<number> {
  const options = parsePruneArgs(argv);
  if (options.help) {
    printPruneHelp();
    return 0;
  }
  if (options.error) {
    console.error(options.error);
    return 2;
  }

  if (options.freezeSourceDir !== undefined) {
    if (!options.freezeVersion) {
      console.error("--freeze requires --version <semver>.");
      return 2;
    }
    try {
      const frozen = freezeReleaseBaseline({
        cwd,
        sourceRunDir: options.freezeSourceDir,
        version: options.freezeVersion,
        destRoot: options.freezeDestRoot,
        force: options.force,
        allowFailed: options.allowFailed,
        sharedArtifacts: options.sharedArtifacts,
      });
      if (options.json) {
        console.log(JSON.stringify(frozen, null, 2));
      } else {
        console.log(`mobile-e2e-mcp prune --freeze ${frozen.version} -> ${frozen.destDir}`);
      }
      return 0;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 2;
    }
  }

  if (options.list) {
    const inventory = listArtifactInventory({
      cwd,
      artifactsDirs: options.artifactsDirs,
      warnOverMb: options.warnOverMb,
      sharedArtifacts: options.sharedArtifacts,
    });
    if (options.json) {
      console.log(JSON.stringify(inventory, null, 2));
    } else {
      const totalMb = (inventory.totalBytes / (1024 * 1024)).toFixed(2);
      console.log(`mobile-e2e-mcp prune --list — entries=${inventory.totalEntries} total=${totalMb}MB`);
      if (inventory.diskWarning) {
        console.warn(`WARNING: ${inventory.diskWarning}`);
      }
      for (const entry of inventory.entries) {
        const sizeMb = (entry.sizeBytes / (1024 * 1024)).toFixed(2);
        const statusPart = entry.overallStatus ? ` status=${entry.overallStatus}` : "";
        const gitPart = entry.provenance?.branch
          ? ` git=${entry.provenance.branch}@${entry.provenance.commitSha ?? "?"}`
          : "";
        console.log(`  - ${entry.path} (${sizeMb}MB${statusPart}${gitPart}${entry.protected ? ", protected" : ""})`);
      }
    }
    return 0;
  }

  const effectiveCwd = resolveArtifactBaseDir(cwd, options.sharedArtifacts);
  let report: PruneExecutionReport;
  try {
    report = runPruneArtifacts({
      cwd: effectiveCwd,
      artifactsDirs: options.artifactsDirs,
      keepLast: options.keepLast,
      maxAgeDays: options.maxAgeDays,
      dryRun: options.dryRun,
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const modeLabel = report.dryRun ? " (dry-run)" : "";
    const mb = (report.reclaimedBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `mobile-e2e-mcp prune${modeLabel} — scanned=${report.scanned} kept=${report.kept} ${report.dryRun ? "would_prune" : "pruned"}=${report.pruned} reclaimed=${mb}MB`,
    );
    for (const entry of report.entries.filter((e) => e.action !== "kept")) {
      console.log(`  - [${entry.action}] ${entry.path} (${entry.reason})`);
    }
  }
  return 0;
}
