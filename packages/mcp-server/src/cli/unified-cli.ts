import path from "node:path";
import process from "node:process";
import { CORE_TOOL_NAMES, TOOL_NAMES } from "@mobile-e2e-mcp/contracts";
import type { InvokableServer } from "@mobile-e2e-mcp/explorer";
import { resolveMcpServerVersion } from "../constants/version.js";
import { main as runDevCli } from "../dev-cli.js";
import { buildToolListMetadata, createServer } from "../index.js";
import { startMcpStdioServer } from "../mcp-stdio-server.js";
import { parseToolsetFlag } from "../toolsets.js";
import { executeAudit } from "./audit-command.js";
import { checkBundleFreshnessWarning, detectMonorepoRootForFreshness } from "./bundle-freshness.js";
import { executeCapture } from "./capture-command.js";
import { executeDiff } from "./diff-command.js";
import { executeDoctor } from "./doctor-command.js";
import { assertExplorerPlatformSupported, toExplorerPlatform } from "./explore-platform.js";
import { executeInit } from "./init-command.js";
import { loadProjectConfig, type ProjectE2EConfig } from "./project-config.js";
import { executePrune } from "./prune-command.js";
import { executeRun } from "./run-command.js";
import { executeSetupAgent } from "./setup-agent-command.js";
import { parseCliPlatform } from "./types.js";
import { executeVerify } from "./verify-command.js";

export function printUnifiedHelp(): void {
  const coreCount = CORE_TOOL_NAMES.length;
  const fullCount = buildToolListMetadata().length;
  console.log(`mobile-e2e-mcp v${resolveMcpServerVersion()}

Usage:
  mobile-e2e-mcp [stdio] [--toolset minimal|core|full]    Start MCP stdio server (default: minimal, 6 gateway tools)
  mobile-e2e-mcp doctor [--platform <ios|android|macos>] [--json]  Check scoped tools and devices
  mobile-e2e-mcp init [options]                   Generate .e2e/config.yaml in current project
  mobile-e2e-mcp explore [options]                Run automatic page exploration
  mobile-e2e-mcp run [flowPath] [options]         Run a deterministic flow or directory with session governance
  mobile-e2e-mcp capture [options]                Directed UI capture (screenshots, UI trees, ax-audit.json, visual-proof.md)
  mobile-e2e-mcp audit [options]                  Run a governed UI-surface audit with baseline gating
  mobile-e2e-mcp diff <baseDir> <headDir> [opts]  Diff two Explorer, visual capture, or matrix runs (Markdown + HTML + strips/videos)
  mobile-e2e-mcp diff export <dirs...> --out <dir> Package screenshots/videos across runs into manifest.json
  mobile-e2e-mcp verify [options]                 Run flows + UI audit + bounded Explorer with unified report
  mobile-e2e-mcp prune [options]                  Prune old artifact runs (--keep-last, --max-age-days, --dry-run)
  mobile-e2e-mcp setup-agent [options]            Install MCP config + workflow guide for an AI client

Toolsets:
  --toolset minimal Expose 6 gateway facade tools (default; all ${fullCount} internal tools via advanced_capability)
  --toolset core    Expose ${coreCount} high-frequency core tools
  --toolset full    Expose all ${fullCount} registered MCP tools
  Env override:     MOBILE_E2E_TOOLSET=minimal|core|full (--toolset flag takes precedence)

Examples:
  mobile-e2e-mcp                                  Start MCP stdio server with minimal gateway toolset
  mobile-e2e-mcp --toolset full                   Start MCP stdio server with all ${fullCount} tools
  mobile-e2e-mcp doctor --platform macos          Check macOS host readiness and TCC trust
  mobile-e2e-mcp init --platform ios --app-id com.example.app --no-prompt
  mobile-e2e-mcp explore --app-id com.example.app --platform android --output ./explore-report --export-flows ./flows/generated
  mobile-e2e-mcp run flows/smoke.yaml --dry-run
  mobile-e2e-mcp audit --baseline-path .e2e/ui-baseline.json --fail-on-regression
  mobile-e2e-mcp diff ./explore-report/base ./explore-report/head --markdown diff.md --html diff.html
  mobile-e2e-mcp setup-agent --target claude --toolset minimal --dry-run`);
}

function printStdioHelp(): void {
  console.log(`Usage: mobile-e2e-mcp stdio [--toolset minimal|core|full]

Start the JSON-RPC MCP stdio server.

Options:
  --toolset <minimal|core|full>   Select exposed toolset (default: minimal, or MOBILE_E2E_TOOLSET)
  --help, -h              Show this help message`);
}

function hasFlag(args: readonly string[], flag: string): boolean {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

/** Short CLI platforms are converted exhaustively; full Explorer platform ids pass through. */
function mapCliPlatformArg(value: string): string {
  const parsed = parseCliPlatform(value);
  if (parsed) return toExplorerPlatform(parsed);
  assertExplorerPlatformSupported(value);
  return value;
}

export function normalizeExploreArgs(
  argv: string[],
  projectConfig?: ProjectE2EConfig,
): string[] {
  const normalized: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];
    if (arg === "--platform" && next) {
      normalized.push("--platform", mapCliPlatformArg(next));
      i += 1;
      continue;
    }
    if (arg.startsWith("--platform=")) {
      const val = arg.slice("--platform=".length);
      normalized.push("--platform", mapCliPlatformArg(val));
      continue;
    }
    normalized.push(arg);
  }

  if (normalized.includes("--help") || normalized.includes("-h") || !projectConfig) {
    return normalized;
  }

  if (projectConfig.appId && !hasFlag(normalized, "--app-id")) {
    normalized.push("--app-id", projectConfig.appId);
  }
  if (projectConfig.appBundlePath && !hasFlag(normalized, "--app-bundle-path")) {
    normalized.push("--app-bundle-path", projectConfig.appBundlePath);
  }
  if (projectConfig.platform && !hasFlag(normalized, "--platform")) {
    normalized.push("--platform", toExplorerPlatform(projectConfig.platform));
  }
  if (projectConfig.deviceId && !hasFlag(normalized, "--device-id")) {
    normalized.push("--device-id", projectConfig.deviceId);
  }
  if (projectConfig.explorer?.mode && !hasFlag(normalized, "--mode")) {
    normalized.push("--mode", projectConfig.explorer.mode);
  }
  if (projectConfig.explorer?.maxDepth !== undefined && !hasFlag(normalized, "--max-depth")) {
    normalized.push("--max-depth", String(projectConfig.explorer.maxDepth));
  }
  if (projectConfig.explorer?.output && !hasFlag(normalized, "--output")) {
    normalized.push("--output", projectConfig.explorer.output);
  }
  if (projectConfig.explorer?.seedFlow && !hasFlag(normalized, "--seed-flow")) {
    normalized.push("--seed-flow", projectConfig.explorer.seedFlow);
  }
  if (projectConfig.explorer?.seedUrl && !hasFlag(normalized, "--seed-url")) {
    normalized.push("--seed-url", projectConfig.explorer.seedUrl);
  }
  if (projectConfig.explorer?.seedTapIds?.length && !hasFlag(normalized, "--seed-tap-id")) {
    for (const id of projectConfig.explorer.seedTapIds) {
      normalized.push("--seed-tap-id", id);
    }
  }
  if (projectConfig.explorer?.scopeContainerId && !hasFlag(normalized, "--scope-container-id")) {
    normalized.push("--scope-container-id", projectConfig.explorer.scopeContainerId);
  }
  if (projectConfig.explorer?.scopeBounds && !hasFlag(normalized, "--scope-bounds")) {
    const b = projectConfig.explorer.scopeBounds;
    normalized.push("--scope-bounds", `${b.x},${b.y},${b.width},${b.height}`);
  }
  if (projectConfig.launchEnv && !hasFlag(normalized, "--launch-env")) {
    for (const [key, value] of Object.entries(projectConfig.launchEnv)) {
      normalized.push("--launch-env", `${key}=${value}`);
    }
  }

  return normalized;
}

export interface UnifiedCliDependencies {
  startMcpStdioServer: typeof startMcpStdioServer;
  executeDoctor: typeof executeDoctor;
  executeInit: typeof executeInit;
  executeRun: typeof executeRun;
  executeCapture: typeof executeCapture;
  executeAudit: typeof executeAudit;
  executeDiff: typeof executeDiff;
  executePrune: typeof executePrune;
  executeVerify: typeof executeVerify;
  executeSetupAgent: typeof executeSetupAgent;
  runDevCli: typeof runDevCli;
  createServer: typeof createServer;
  loadProjectConfig: typeof loadProjectConfig;
  runExplore: (args: string[], server: InvokableServer) => Promise<void>;
  checkBundleFreshness?: (cwd: string) => string | null;
}

const defaultDeps: UnifiedCliDependencies = {
  startMcpStdioServer,
  executeDoctor,
  executeInit,
  executeRun,
  executeCapture,
  executeAudit,
  executeDiff,
  executePrune,
  executeVerify,
  executeSetupAgent,
  runDevCli,
  createServer,
  loadProjectConfig,
  runExplore: async (args, server) => {
    const { explore } = await import("@mobile-e2e-mcp/explorer");
    await explore(args, server);
  },
  checkBundleFreshness: (cwd) => {
    const argv1Dir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : undefined;
    const repoRoot =
      detectMonorepoRootForFreshness(cwd) ??
      (argv1Dir ? detectMonorepoRootForFreshness(argv1Dir) : undefined);
    return checkBundleFreshnessWarning({ repoRoot });
  },
};

export async function runUnifiedCli(
  argv: string[] = process.argv.slice(2),
  deps: Partial<UnifiedCliDependencies> = {},
  cwd: string = process.cwd(),
): Promise<number> {
  const resolvedDeps: UnifiedCliDependencies = { ...defaultDeps, ...deps };
  const effectiveWorkDir = process.env.M2E_WORK_DIR?.trim() || process.env.MCP_EVIDENCE_DIR?.trim() || cwd;
  const createScopedServer = () => resolvedDeps.createServer({ workDir: effectiveWorkDir });

  if (argv.length === 0) {
    await resolvedDeps.startMcpStdioServer({ argv: [] });
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  }

  const first = argv[0] ?? "";
  const rest = argv.slice(1);

  if (
    first !== "stdio" &&
    first !== "--help" &&
    first !== "-h" &&
    first !== "help" &&
    first !== "--version" &&
    first !== "-v" &&
    !rest.includes("--help") &&
    !rest.includes("-h") &&
    !rest.includes("--json")
  ) {
    const warning = resolvedDeps.checkBundleFreshness?.(cwd);
    if (warning) {
      console.error(warning);
    }
  }

  if (first === "--help" || first === "-h" || first === "help") {
    printUnifiedHelp();
    return 0;
  }

  if (first === "--version" || first === "-v") {
    console.log(resolveMcpServerVersion());
    return 0;
  }

  if (first === "stdio") {
    if (rest.includes("--help") || rest.includes("-h")) {
      printStdioHelp();
      return 0;
    }
    await resolvedDeps.startMcpStdioServer({ argv: rest });
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  }

  const toolsetParse = parseToolsetFlag(argv);
  if (toolsetParse.error && (first === "--toolset" || first.startsWith("--toolset="))) {
    console.error(toolsetParse.error);
    return 2;
  }
  if (toolsetParse.toolset && toolsetParse.remainingArgs.length === 0) {
    await resolvedDeps.startMcpStdioServer({ argv });
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  }

  if (first === TOOL_NAMES.doctor) {
    return resolvedDeps.executeDoctor(createScopedServer(), rest);
  }

  if (first === "init") {
    const result = await resolvedDeps.executeInit(rest, { cwd });
    return result.exitCode;
  }

  if (first === "explore") {
    const wantsHelp = rest.includes("--help") || rest.includes("-h");
    let normalizedArgs: string[];
    try {
      const loadedConfig = wantsHelp ? undefined : await resolvedDeps.loadProjectConfig(cwd);
      normalizedArgs = normalizeExploreArgs(rest, loadedConfig?.config);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
    await resolvedDeps.runExplore(
      normalizedArgs,
      createScopedServer() as unknown as InvokableServer,
    );
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  }

  if (first === "run") {
    return resolvedDeps.executeRun(createScopedServer(), rest, cwd);
  }

  if (first === "capture") {
    return resolvedDeps.executeCapture(createScopedServer(), rest, {}, cwd);
  }

  if (first === "audit") {
    return resolvedDeps.executeAudit(createScopedServer(), rest, cwd);
  }

  if (first === "diff") {
    return resolvedDeps.executeDiff(rest, {}, cwd);
  }

  if (first === "prune") {
    return resolvedDeps.executePrune(rest, cwd);
  }

  if (first === "verify") {
    return resolvedDeps.executeVerify(createScopedServer(), rest, {}, cwd);
  }

  if (first === "setup-agent") {
    return resolvedDeps.executeSetupAgent(rest, cwd);
  }

  if (first.startsWith("-")) {
    await resolvedDeps.runDevCli(argv);
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  }

  console.error(`Unknown command: "${first}". Run "mobile-e2e-mcp --help" for usage.`);
  return 2;
}
