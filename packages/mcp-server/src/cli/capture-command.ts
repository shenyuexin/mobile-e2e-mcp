import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  removeIosAppSandboxPath,
  selectUnlockedIosSimulator,
  withIosSimulatorUiEnvironment,
  withSimulatorLock,
  type IosSimulatorAppearance,
  type IosSimulatorDeviceFamily,
} from "@mobile-e2e-mcp/adapter-maestro";
import { directHttpRequest } from "./verify-probes.js";
import {
  TOOL_NAMES,
  type AuditUiSurfaceData,
  type LaunchAppInput,
  type Platform,
  type RunnerProfile,
  type StartSessionInput,
} from "@mobile-e2e-mcp/contracts";
import type { MobileE2EMcpServer } from "../server.js";
import { requireCliFlagValue } from "./cli-args.js";
import { parseCliPlatform } from "./types.js";
import {
  applyCaptureStateStub,
  emitCaptureContactSheet,
  isCaptureExtraFlag,
  prepareCaptureStateStub,
  resolveCaptureExtrasFlags,
  type CaptureStateStubSummary,
} from "./capture-extras.js";
import { loadProjectConfig, type ProjectE2EConfig } from "./project-config.js";
import { collectGitProvenance, resolveArtifactBaseDir, type GitProvenance } from "./provenance.js";

const CAPTURE_STEP_OPS = [
  "tapText",
  "tapPoint",
  "tap",
  "type",
  "waitGone",
  "wait",
  "sleep",
  "capture",
  "httpPost",
] as const;

const SURFACE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type CaptureStep =
  | { op: "tap"; resourceId: string }
  | { op: "tapText"; text: string }
  | { op: "tapPoint"; x: number; y: number }
  | { op: "type"; resourceId: string; value: string }
  | { op: "wait"; resourceId: string }
  | { op: "waitGone"; resourceId: string }
  | { op: "sleep"; ms: number }
  | { op: "capture"; surfaceName: string }
  | { op: "httpPost"; url: string };

export interface CaptureRecipeFile {
  platform?: Platform;
  deviceId?: string;
  deviceFamily?: IosSimulatorDeviceFamily;
  slotPrefix?: string;
  cleanSandboxPaths?: string[];
  appId?: string;
  runnerProfile?: RunnerProfile;
  policyProfile?: string;
  appearance?: IosSimulatorAppearance;
  showcaseStatusBar?: boolean;
  ensureEnglishKeyboard?: boolean;
  lockSimulator?: boolean;
  launchEnv?: Record<string, string>;
  noLaunch?: boolean;
  i18nKeyPrefixes?: string[];
  strictUi?: boolean;
  steps?: Array<string | CaptureStep>;
}

export interface CaptureCommandOptions {
  configPath?: string;
  platform?: Platform;
  deviceId?: string;
  deviceFamily?: IosSimulatorDeviceFamily;
  slotPrefix?: string;
  cleanSandboxPaths: string[];
  appId?: string;
  runnerProfile?: RunnerProfile;
  policyProfile?: string;
  appearance?: IosSimulatorAppearance;
  showcaseStatusBar: boolean;
  ensureEnglishKeyboard: boolean;
  lockSimulator: boolean;
  sharedArtifacts: boolean;
  launchEnv: Record<string, string>;
  noLaunch: boolean;
  recipePath?: string;
  rawSteps?: string;
  i18nKeyPrefixes: string[];
  strictUi: boolean;
  emitContactSheet: boolean;
  contactSheetPath?: string;
  contactSheetCols?: number;
  stateStubRaw?: string;
  outputDir?: string;
  dryRun: boolean;
  json: boolean;
  help: boolean;
  error?: string;
}

export interface CaptureCommandDependencies {
  withSimulatorUi?: typeof withIosSimulatorUiEnvironment;
  withSimulatorLock?: typeof withSimulatorLock;
  selectUnlockedIosSimulator?: typeof selectUnlockedIosSimulator;
  removeIosAppSandboxPath?: typeof removeIosAppSandboxPath;
  httpPostFn?: (url: string) => Promise<{ ok: boolean; status: number; bodyText: string }>;
  sleep?: (ms: number) => Promise<void>;
}

function assertLoopbackHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid httpPost URL '${rawUrl}'.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "http:" || (host !== "127.0.0.1" && host !== "localhost" && host !== "::1")) {
    throw new Error(`httpPost only allows loopback http://127.0.0.1|localhost URLs, got '${rawUrl}'.`);
  }
  return parsed.toString();
}

/** Splits a comma-separated capture step DSL string while preserving commas inside step payloads like `tapPoint:10,20`. */
export function splitCaptureStepList(input: string): string[] {
  const text = String(input ?? "").trim();
  if (!text) return [];
  const re = new RegExp(`(?:^|,\\s*)(?=(?:${CAPTURE_STEP_OPS.join("|")}):)`, "g");
  const starts: number[] = [];
  let match = re.exec(text);
  while (match) {
    starts.push(match.index + match[0].length);
    if (match[0].length === 0) re.lastIndex += 1;
    match = re.exec(text);
  }
  if (starts.length === 0) return [text];
  return starts
    .map((start, idx) => {
      const next = idx + 1 < starts.length ? starts[idx + 1]! : text.length;
      let end = next;
      while (end > start && /[\s,]/.test(text[end - 1] ?? "")) {
        end -= 1;
      }
      return text.slice(start, end).trim();
    })
    .filter(Boolean);
}

/** Parses one capture DSL token (e.g. `tap:btn.save`, `tapPoint:120,240`, `capture:main`). */
export function parseCaptureStep(raw: string): CaptureStep {
  const token = String(raw ?? "").trim();
  const colon = token.indexOf(":");
  if (colon <= 0) {
    throw new Error(`Invalid step '${token}'. Expected <op>:<payload>.`);
  }
  const op = token.slice(0, colon);
  const rest = token.slice(colon + 1);
  switch (op) {
    case "tap":
    case "wait":
    case "waitGone":
      if (!rest || /\s/.test(rest)) {
        throw new Error(`Invalid ${op} resourceId '${rest}'.`);
      }
      return { op, resourceId: rest };
    case "tapText":
      if (!rest) throw new Error("tapText requires visible text.");
      return { op, text: rest };
    case "tapPoint": {
      const m = rest.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
      if (!m) throw new Error(`Invalid tapPoint '${rest}'. Expected tapPoint:<x>,<y>.`);
      return { op, x: Number(m[1]), y: Number(m[2]) };
    }
    case "type": {
      const eq = rest.indexOf("=");
      if (eq <= 0) throw new Error(`Invalid type step '${token}'. Expected type:<resourceId>=<text>.`);
      return { op, resourceId: rest.slice(0, eq), value: rest.slice(eq + 1) };
    }
    case "sleep": {
      const ms = Number(rest);
      if (!Number.isInteger(ms) || ms < 0) {
        throw new Error(`Invalid sleep '${rest}'. Expected non-negative integer milliseconds.`);
      }
      return { op, ms };
    }
    case "capture":
      if (!SURFACE_NAME_PATTERN.test(rest)) {
        throw new Error(`Invalid capture surface '${rest}'. Use letters, digits, '.', '_' or '-'.`);
      }
      return { op, surfaceName: rest };
    case "httpPost":
      return { op, url: assertLoopbackHttpUrl(rest) };
    default:
      throw new Error(`Unknown step op '${op}'. Expected ${CAPTURE_STEP_OPS.join(", ")}.`);
  }
}

function parseStepObject(raw: unknown): CaptureStep {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid capture recipe step: ${JSON.stringify(raw)}`);
  }
  const s = raw as Record<string, unknown>;
  switch (s.op) {
    case "tap":
    case "wait":
    case "waitGone":
      return parseCaptureStep(`${s.op}:${String(s.resourceId ?? "")}`);
    case "tapText":
      return parseCaptureStep(`tapText:${String(s.text ?? "")}`);
    case "tapPoint":
      return parseCaptureStep(`tapPoint:${String(s.x ?? "")},${String(s.y ?? "")}`);
    case "type":
      return parseCaptureStep(`type:${String(s.resourceId ?? "")}=${String(s.value ?? s.text ?? "")}`);
    case "sleep":
      return parseCaptureStep(`sleep:${String(s.ms ?? "")}`);
    case "capture":
      return parseCaptureStep(`capture:${String(s.surfaceName ?? "")}`);
    case "httpPost":
      return parseCaptureStep(`httpPost:${String(s.url ?? "")}`);
    default:
      throw new Error(`Unknown recipe step op '${String(s.op)}'.`);
  }
}

/** Parses a step list from a DSL string or recipe step array and enforces unique capture surface names. */
export function parseCaptureSteps(input: string | Array<string | CaptureStep> | undefined): CaptureStep[] {
  if (!input) return [];
  const tokens = Array.isArray(input) ? input : splitCaptureStepList(input);
  const steps = tokens.map((token) => (typeof token === "string" ? parseCaptureStep(token) : parseStepObject(token)));
  const seenSurfaces = new Set<string>();
  for (const step of steps) {
    if (step.op !== "capture") continue;
    if (seenSurfaces.has(step.surfaceName)) {
      throw new Error(`Duplicate capture surface '${step.surfaceName}'.`);
    }
    seenSurfaces.add(step.surfaceName);
  }
  return steps;
}

function printCaptureHelp(): void {
  console.log(`Usage: mobile-e2e-mcp capture [options]

Capture directed UI surfaces (screenshots + UI trees + ax-audit.json + visual-proof.md)
with optional iOS simulator appearance / 9:41 showcase status-bar lifecycle management.

Options:
  --config <path>                Project config path (default: .e2e/config.yaml)
  --platform <ios|android|macos>  Target platform override
  --device-id <id>               Target device ID or simulator UDID
  --device-family <family>       Auto-select idle iOS simulator (ipad|ipad-mini|iphone|duo|any)
  --slot-prefix <prefix>         Worktree simulator slot prefix (e.g. App-UT-)
  --clean-sandbox-path <relPath> Remove relative path in iOS app data container before launch (repeatable)
  --app-id <id>                  Target bundle ID / package name
  --runner-profile <profile>     phase1 | native_android | native_ios | flutter_android
  --policy-profile <profile>     Policy profile override
  --appearance <light|dark>      Temporary iOS simulator appearance (restored on exit)
  --showcase-status-bar          Apply 9:41 clean iOS simulator status bar (cleared on exit)
  --ensure-english-keyboard      Promote en_* first in iOS simulator AppleKeyboards
  --lock-simulator               Acquire exclusive iOS simulator lock for capture run
  --shared-artifacts             Store relative outputs in main git common root across worktrees
  --launch-env <KEY=VAL>         App launch env var override (repeatable)
  --no-launch                    Skip launch_app and capture current foreground screen
  --recipe <path.json>           Declarative JSON capture recipe
  --steps "<op:arg,...>"         Directed step DSL:
                                   tap:<id>  tapText:<txt>  tapPoint:<x>,<y>
                                   type:<id>=<val>  wait:<id>  waitGone:<id>
                                   sleep:<ms>  capture:<surface>  httpPost:<loopbackUrl>
  --i18n-prefix <p1,p2>          i18n key prefix filter for raw-key audit (repeatable)
  --strict-ui                    Promote advisory AX findings to blocking failures
  --emit-contact-sheet [path]    Compose captured screenshots into contact-sheet.png
  --contact-sheet-cols <n>       Contact sheet columns (default: 3)
  --state-stub <jsonOrPath>      Seed launch env / files / launch URL before capture
  --output <dir>                 Output directory (default: ./output/e2e-capture/<runId>)
  --dry-run                      Print resolved capture plan without device mutations
  --json                         Print structured JSON summary
  --help, -h                     Show this help message`);
}

export function parseCaptureArgs(argv: string[]): CaptureCommandOptions {
  const extras = resolveCaptureExtrasFlags(argv);
  const options: CaptureCommandOptions = {
    emitContactSheet: extras.flags.emitContactSheet,
    contactSheetPath: extras.flags.contactSheetPath,
    contactSheetCols: extras.flags.contactSheetCols,
    stateStubRaw: extras.flags.stateStubRaw,
    showcaseStatusBar: false,
    ensureEnglishKeyboard: false,
    lockSimulator: false,
    sharedArtifacts: false,
    cleanSandboxPaths: [],
    launchEnv: {},
    noLaunch: false,
    i18nKeyPrefixes: [],
    strictUi: false,
    dryRun: false,
    json: false,
    help: false,
  };
  if (extras.error) {
    options.error = extras.error;
    return options;
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];

    if (isCaptureExtraFlag(arg)) {
      const value = argv[i + 1];
      if (value !== undefined && !value.startsWith("-")) i += 1;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--strict-ui") {
      options.strictUi = true;
    } else if (arg === "--showcase-status-bar") {
      options.showcaseStatusBar = true;
    } else if (arg === "--ensure-english-keyboard") {
      options.ensureEnglishKeyboard = true;
    } else if (arg === "--lock-simulator") {
      options.lockSimulator = true;
    } else if (arg === "--shared-artifacts") {
      options.sharedArtifacts = true;
    } else if (arg === "--no-launch") {
      options.noLaunch = true;
    } else if (arg === "--platform") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parsedPlatform = parseCliPlatform(next);
      if (!parsedPlatform) {
        options.error = `Invalid --platform "${next}". Expected one of: android, ios, macos.`;
        return options;
      }
      options.platform = parsedPlatform;
      i += 1;
    } else if (arg === "--appearance") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (next !== "light" && next !== "dark") {
        options.error = `Invalid --appearance "${next}". Expected "light" or "dark".`;
        return options;
      }
      options.appearance = next;
      i += 1;
    } else if (arg === "--launch-env") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const eq = next!.indexOf("=");
      if (eq <= 0) {
        options.error = `Invalid --launch-env "${next}". Expected KEY=VALUE.`;
        return options;
      }
      options.launchEnv[next!.slice(0, eq)] = next!.slice(eq + 1);
      i += 1;
    } else if (arg === "--i18n-prefix") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      for (const item of next!.split(",").map((s) => s.trim()).filter(Boolean)) {
        options.i18nKeyPrefixes.push(item);
      }
      i += 1;
    } else if (arg === "--device-family") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (next !== "ipad" && next !== "ipad-mini" && next !== "iphone" && next !== "duo" && next !== "any") {
        options.error = `Invalid --device-family "${next}". Expected ipad, ipad-mini, iphone, duo, or any.`;
        return options;
      }
      options.deviceFamily = next;
      i += 1;
    } else if (arg === "--clean-sandbox-path") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.cleanSandboxPaths.push(next!);
      i += 1;
    } else if (
      arg === "--config" ||
      arg === "--device-id" ||
      arg === "--slot-prefix" ||
      arg === "--app-id" ||
      arg === "--runner-profile" ||
      arg === "--policy-profile" ||
      arg === "--recipe" ||
      arg === "--steps" ||
      arg === "--output"
    ) {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (arg === "--config") options.configPath = next;
      if (arg === "--device-id") options.deviceId = next;
      if (arg === "--slot-prefix") options.slotPrefix = next;
      if (arg === "--app-id") options.appId = next;
      if (arg === "--runner-profile") options.runnerProfile = next as RunnerProfile;
      if (arg === "--policy-profile") options.policyProfile = next;
      if (arg === "--recipe") options.recipePath = next;
      if (arg === "--steps") options.rawSteps = next;
      if (arg === "--output") options.outputDir = next;
      i += 1;
    } else if (arg.startsWith("-")) {
      options.error = `Unknown option "${arg}". Run "mobile-e2e-mcp capture --help" for usage.`;
      return options;
    } else {
      options.error = `Unexpected argument "${arg}". Run "mobile-e2e-mcp capture --help" for usage.`;
      return options;
    }
  }

  return options;
}

function summarizeVisibleIds(nodes: Array<{ resourceId?: string }>, limit = 40): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const id = node.resourceId?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

function extractIdsFromRawInspectContent(content: string, limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  try {
    const parsed = JSON.parse(content) as unknown;
    const walk = (node: unknown) => {
      if (!node || out.length >= limit) return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      if (typeof node === "object") {
        const rec = node as Record<string, unknown>;
        const rawId = rec.AXUniqueId ?? rec.identifier ?? rec.resourceId;
        if (typeof rawId === "string" && rawId.trim() && !seen.has(rawId.trim())) {
          seen.add(rawId.trim());
          out.push(rawId.trim());
        }
        if (Array.isArray(rec.children)) {
          walk(rec.children);
        }
      }
    };
    walk(parsed);
  } catch {
    const attrRe = /resource-id="([^"]+)"/g;
    let match = attrRe.exec(content);
    while (match && out.length < limit) {
      const id = match[1]?.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
      match = attrRe.exec(content);
    }
  }
  return out;
}

function extractVisibleIdsFromInspectData(data: unknown, limit = 40): string[] {
  if (!data || typeof data !== "object") return [];
  const rec = data as {
    compactNodes?: Array<{ id?: string }>;
    nodes?: Array<{ resourceId?: string }>;
    content?: string;
    summary?: { sampleNodes?: Array<{ resourceId?: string }> };
  };
  if (Array.isArray(rec.compactNodes)) {
    const compactIds = summarizeVisibleIds(
      rec.compactNodes.map((n) => ({ resourceId: n.id })),
      limit,
    );
    if (compactIds.length > 0) return compactIds;
  }
  if (Array.isArray(rec.nodes)) {
    return summarizeVisibleIds(rec.nodes, limit);
  }
  if (typeof rec.content === "string" && rec.content.trim().length > 0) {
    const fromContent = extractIdsFromRawInspectContent(rec.content, limit);
    if (fromContent.length > 0) return fromContent;
  }
  if (Array.isArray(rec.summary?.sampleNodes)) {
    return summarizeVisibleIds(
      rec.summary.sampleNodes.map((n) => ({ resourceId: n.resourceId })),
      limit,
    );
  }
  return [];
}

export interface CaptureSurfaceAuditSummary {
  surface: string;
  screenshotRelPath?: string;
  uiTreeRelPath?: string;
  counts: {
    edgeClipping: number;
    siblingOverlaps: number;
    severeSmallTargets: number;
    missingA11yId: number;
    duplicateA11yIds: number;
    rawI18nKeys: number;
    zeroSize: number;
  };
  blocking: number;
  advisory: number;
  passed: boolean;
}

function classifyAuditSurface(
  surface: string,
  audit: AuditUiSurfaceData | undefined,
  strictUi: boolean,
  screenshotRelPath?: string,
  uiTreeRelPath?: string,
): CaptureSurfaceAuditSummary {
  const c = audit?.issueCounts;
  const counts = {
    edgeClipping: c?.edgeClipping ?? 0,
    siblingOverlaps: c?.siblingOverlaps ?? 0,
    severeSmallTargets: c?.severeSmallTargets ?? 0,
    missingA11yId: c?.missingA11yId ?? 0,
    duplicateA11yIds: c?.duplicateA11yIds ?? 0,
    rawI18nKeys: c?.rawI18nKeys ?? 0,
    zeroSize: c?.zeroSize ?? 0,
  };
  const blocking = strictUi
    ? counts.edgeClipping +
      counts.siblingOverlaps +
      counts.severeSmallTargets +
      counts.missingA11yId +
      counts.duplicateA11yIds +
      counts.rawI18nKeys +
      counts.zeroSize
    : counts.edgeClipping + counts.zeroSize;
  const advisory = strictUi
    ? 0
    : counts.siblingOverlaps +
      counts.severeSmallTargets +
      counts.missingA11yId +
      counts.duplicateA11yIds +
      counts.rawI18nKeys;
  return {
    surface,
    ...(screenshotRelPath ? { screenshotRelPath } : {}),
    ...(uiTreeRelPath ? { uiTreeRelPath } : {}),
    counts,
    blocking,
    advisory,
    passed: blocking === 0,
  };
}

function renderVisualProofMarkdown(payload: {
  platform: Platform;
  deviceId?: string;
  appId?: string;
  appearance?: IosSimulatorAppearance;
  showcaseStatusBar: boolean;
  strictUi: boolean;
  outputDir: string;
  provenance?: GitProvenance;
  surfaces: CaptureSurfaceAuditSummary[];
  stepError?: string;
  visibleIdsAtFailure?: string[];
  contactSheetPath?: string;
  stateStub?: CaptureStateStubSummary;
  passed: boolean;
}): string {
  const lines = [
    "# Visual proof",
    "",
    `- platform: ${payload.platform}`,
    `- deviceId: ${payload.deviceId ?? "auto"}`,
    `- appId: ${payload.appId ?? "unset"}`,
    `- appearance: ${payload.appearance ?? "unchanged"}`,
    `- showcaseStatusBar: ${String(payload.showcaseStatusBar)}`,
    `- strictUi: ${String(payload.strictUi)}`,
    `- outputDir: ${payload.outputDir}`,
    `- contactSheet: ${payload.contactSheetPath ?? "not requested"}`,
    `- stateStub: ${payload.stateStub?.configured ? `env=[${payload.stateStub.envKeys.join(", ")}] files=${payload.stateStub.filesCopied}/${payload.stateStub.filesPlanned} clearState=${String(payload.stateStub.clearState)}` : "not configured"}`,
    ...(payload.provenance?.branch
      ? [`- git: \`${payload.provenance.branch}@${payload.provenance.commitSha ?? "?"}\` (${payload.provenance.worktreeSlug}${payload.provenance.dirty ? ", dirty" : ""})`]
      : []),
    `- passed: ${String(payload.passed)}`,
    "",
    "## Screenshots",
    "",
  ];
  const shots = payload.surfaces.map((s) => s.screenshotRelPath).filter(Boolean);
  if (shots.length === 0) {
    lines.push("- (none)");
  } else {
    for (const shot of shots) lines.push(`- \`${shot}\``);
  }
  lines.push("", "## AX summary", "");
  for (const s of payload.surfaces) {
    lines.push(
      `- \`${s.surface}\`: blocking=${s.blocking}, advisory=${s.advisory}, edgeClipping=${s.counts.edgeClipping}, overlap=${s.counts.siblingOverlaps}, <36pt=${s.counts.severeSmallTargets}, missingId=${s.counts.missingA11yId}, dupId=${s.counts.duplicateA11yIds}, rawI18n=${s.counts.rawI18nKeys}, zeroSize=${s.counts.zeroSize}`,
    );
  }
  if (payload.stepError) {
    lines.push("", "## Step error", "", `- ${payload.stepError}`);
  }
  if (payload.visibleIdsAtFailure && payload.visibleIdsAtFailure.length > 0) {
    lines.push("", "## Visible ids at failure", "");
    for (const id of payload.visibleIdsAtFailure) lines.push(`- \`${id}\``);
  }
  lines.push(
    "",
    "Main coding sessions should read this file and `ax-audit.json` only; delegate PNG inspection to a read-only visual subagent.",
    "",
  );
  return lines.join("\n");
}

/** Runs `mobile-e2e-mcp capture`: directed UI capture with 4-piece bundle and simulator lifecycle restore. */
export async function executeCapture(
  server: MobileE2EMcpServer,
  argv: string[],
  deps: CaptureCommandDependencies = {},
  cwd: string = process.cwd(),
): Promise<number> {
  const options = parseCaptureArgs(argv);
  if (options.help) {
    printCaptureHelp();
    return 0;
  }
  if (options.error) {
    console.error(options.error);
    return 2;
  }

  let projectConfig: ProjectE2EConfig | undefined;
  let recipe: CaptureRecipeFile = {};
  let steps: CaptureStep[];
  try {
    projectConfig = (await loadProjectConfig(cwd, options.configPath))?.config;
    if (options.recipePath) {
      const absRecipe = path.resolve(cwd, options.recipePath);
      if (!existsSync(absRecipe)) {
        throw new Error(`Capture recipe file not found: ${absRecipe}`);
      }
      recipe = JSON.parse(readFileSync(absRecipe, "utf-8")) as CaptureRecipeFile;
    }
    const rawStepSource = options.rawSteps ?? recipe.steps;
    steps = parseCaptureSteps(rawStepSource);
    if (!steps.some((s) => s.op === "capture")) {
      steps.push({ op: "capture", surfaceName: "surface" });
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  const platform: Platform = options.platform ?? recipe.platform ?? projectConfig?.platform ?? "ios";
  let deviceId = options.deviceId ?? recipe.deviceId ?? projectConfig?.deviceId;
  const deviceFamily = options.deviceFamily ?? recipe.deviceFamily;
  const slotPrefix = options.slotPrefix ?? recipe.slotPrefix;
  const cleanSandboxPaths = options.cleanSandboxPaths.length > 0
    ? options.cleanSandboxPaths
    : (recipe.cleanSandboxPaths ?? []);
  const appId = options.appId ?? recipe.appId ?? projectConfig?.appId;
  const runnerProfile = options.runnerProfile ?? recipe.runnerProfile ?? projectConfig?.runnerProfile;
  const policyProfile = options.policyProfile ?? recipe.policyProfile ?? projectConfig?.policyProfile;
  const appearance = options.appearance ?? recipe.appearance;
  const showcaseStatusBar = options.showcaseStatusBar || recipe.showcaseStatusBar === true;
  const ensureEnglishKeyboard = options.ensureEnglishKeyboard || recipe.ensureEnglishKeyboard === true;
  const lockSimulator = options.lockSimulator || recipe.lockSimulator === true;
  const noLaunch = options.noLaunch || recipe.noLaunch === true;
  const strictUi = options.strictUi || recipe.strictUi === true;
  const i18nKeyPrefixes = options.i18nKeyPrefixes.length > 0
    ? options.i18nKeyPrefixes
    : (recipe.i18nKeyPrefixes ?? []);
  const launchEnv: Record<string, string> = {
    ...(projectConfig?.launchEnv ?? {}),
    ...(recipe.launchEnv ?? {}),
    ...options.launchEnv,
  };
  const stubPrep = prepareCaptureStateStub(options.stateStubRaw, cwd, options.dryRun, launchEnv);
  Object.assign(launchEnv, stubPrep.launchEnv);
  if (stubPrep.error) { console.error(stubPrep.error); return 2; }
  const stateStubSummary = stubPrep.summary;
  const provenance = collectGitProvenance(cwd);
  const runId = `capture-${Date.now()}`;
  const outputRelOrRaw = options.outputDir ?? path.join("output", "e2e-capture", runId);
  const outputBaseDir = resolveArtifactBaseDir(cwd, options.sharedArtifacts);
  const outputDir = path.isAbsolute(outputRelOrRaw)
    ? outputRelOrRaw
    : path.resolve(outputBaseDir, outputRelOrRaw);

  const captures = steps.filter((s): s is Extract<CaptureStep, { op: "capture" }> => s.op === "capture").map((s) => s.surfaceName);
  if (options.dryRun) {
    const plan = {
      dryRun: true,
      platform,
      deviceId: deviceId ?? null,
      appId: appId ?? null,
      appearance: appearance ?? null,
      showcaseStatusBar,
      ensureEnglishKeyboard,
      noLaunch,
      strictUi,
      outputDir,
      steps,
      captures,
      stateStub: stateStubSummary,
      artifacts: [
        "screenshots/<surface>.png",
        "ui_tree/<surface>.json",
        "ax-audit.json",
        "visual-proof.md",
      ],
    };
    if (options.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log(`mobile-e2e-mcp capture --dry-run\n  platform=${platform} deviceId=${deviceId ?? "auto"} appId=${appId ?? "unset"}\n  outputDir=${outputDir}\n  captures=${captures.join(", ")}`);
    }
    return 0;
  }

  if (platform === "ios" && !deviceId && !options.dryRun && (deviceFamily || slotPrefix)) {
    const devRes = await server.invoke(TOOL_NAMES.listDevices, { includeUnavailable: false });
    const iosDevices = devRes.status === "success" ? (devRes.data?.ios ?? []) : [];
    const pick = await (deps.selectUnlockedIosSimulator ?? selectUnlockedIosSimulator)(iosDevices, {
      deviceFamily,
      worktreeSlotPrefix: slotPrefix,
      installedBundleId: appId,
      repoRoot: cwd,
    });
    if (!pick.selected) {
      console.error(
        `No unlocked iOS simulator matched selection criteria (family=${deviceFamily ?? "any"}, skippedLocked=${pick.skippedLockedCount}).`,
      );
      return 1;
    }
    deviceId = pick.selected.id;
  }

  mkdirSync(path.join(outputDir, "screenshots"), { recursive: true });
  mkdirSync(path.join(outputDir, "ui_tree"), { recursive: true });

  const withSimUi = deps.withSimulatorUi ?? withIosSimulatorUiEnvironment;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const postLoopback =
    deps.httpPostFn ??
    (async (url: string) =>
      directHttpRequest(url, 15000, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }));

  const runCore = async () => {
    const sandboxCleanups: Array<{ relativePath: string; removed: boolean; reason?: string }> = [];
    if (platform === "ios" && deviceId && appId && cleanSandboxPaths.length > 0) {
      const removeFn = deps.removeIosAppSandboxPath ?? removeIosAppSandboxPath;
      for (const relativePath of cleanSandboxPaths) {
        const res = await removeFn({ udid: deviceId, bundleId: appId, relativePath, repoRoot: cwd });
        sandboxCleanups.push({
          relativePath,
          removed: res.removed,
          ...(res.reason ? { reason: res.reason } : {}),
        });
      }
    }
    const startInput: StartSessionInput = {
      platform,
      profile: runnerProfile ?? null,
      policyProfile,
      harnessConfigPath: projectConfig?.harnessConfigPath,
      ...(deviceId ? { deviceId } : {}),
      ...(appId ? { appId } : {}),
    };
    const startRes = await server.invoke(TOOL_NAMES.startSession, startInput);
    if (startRes.status !== "success") {
      throw new Error(`start_session failed (${startRes.reasonCode}): ${startRes.nextSuggestions.join(" | ")}`);
    }
    const sessionId = startRes.data.sessionId;
    const surfaces: CaptureSurfaceAuditSummary[] = [];
    let stepError: string | undefined;
    let visibleIdsAtFailure: string[] = [];

    try {
      if (!noLaunch) {
        const launchInput: LaunchAppInput = {
          sessionId,
          platform,
          ...(deviceId ? { deviceId } : {}),
          ...(appId ? { appId } : {}),
          ...(Object.keys(launchEnv).length > 0 ? { launchEnv } : {}),
          terminateRunning: true,
        };
        const launchRes = await server.invoke(TOOL_NAMES.launchApp, launchInput);
        if (launchRes.status === "failed") {
          throw new Error(`launch_app failed (${launchRes.reasonCode}): ${launchRes.nextSuggestions.join(" | ")}`);
        }
      }

      for (const step of steps) {
        if (step.op === "tap") {
          const r = await server.invoke(TOOL_NAMES.tapElement, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            resourceId: step.resourceId,
          });
          if (r.status !== "success") {
            throw new Error(`tap:${step.resourceId} failed (${r.reasonCode}): ${r.nextSuggestions.join(" | ")}`);
          }
        } else if (step.op === "tapText") {
          const r = await server.invoke(TOOL_NAMES.tapElement, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            text: step.text,
          });
          if (r.status !== "success") {
            throw new Error(`tapText:${step.text} failed (${r.reasonCode}): ${r.nextSuggestions.join(" | ")}`);
          }
        } else if (step.op === "tapPoint") {
          const r = await server.invoke(TOOL_NAMES.tap, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            x: step.x,
            y: step.y,
          });
          if (r.status !== "success") {
            throw new Error(`tapPoint:${step.x},${step.y} failed (${r.reasonCode})`);
          }
        } else if (step.op === "type") {
          const r = await server.invoke(TOOL_NAMES.typeIntoElement, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            resourceId: step.resourceId,
            value: step.value,
          });
          if (r.status !== "success") {
            throw new Error(`type:${step.resourceId} failed (${r.reasonCode}): ${r.nextSuggestions.join(" | ")}`);
          }
        } else if (step.op === "wait") {
          const r = await server.invoke(TOOL_NAMES.waitForUi, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            resourceId: step.resourceId,
            waitUntil: "visible",
            timeoutMs: 10000,
          });
          if (r.status !== "success") {
            throw new Error(`wait:${step.resourceId} failed (${r.reasonCode})`);
          }
        } else if (step.op === "waitGone") {
          const r = await server.invoke(TOOL_NAMES.waitForUi, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            resourceId: step.resourceId,
            waitUntil: "gone",
            timeoutMs: 8000,
          });
          if (r.status !== "success") {
            throw new Error(`waitGone:${step.resourceId} failed (${r.reasonCode})`);
          }
        } else if (step.op === "sleep") {
          await sleep(step.ms);
        } else if (step.op === "httpPost") {
          const postRes = await postLoopback(step.url);
          if (!postRes.ok) {
            throw new Error(`httpPost:${step.url} failed with HTTP ${postRes.status}: ${postRes.bodyText.slice(0, 160)}`);
          }
        } else if (step.op === "capture") {
          const uiRel = `ui_tree/${step.surfaceName}.json`;
          const shotRel = `screenshots/${step.surfaceName}.png`;
          const uiAbs = path.join(outputDir, uiRel);
          const shotAbs = path.join(outputDir, shotRel);
          const auditRes = await server.invoke(TOOL_NAMES.auditUiSurface, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            surfaceName: step.surfaceName,
            outputPath: uiAbs,
            ...(appearance || deviceId
              ? {
                  baselineMetadata: {
                    ...(appearance ? { appearance } : {}),
                    ...(deviceId ? { deviceId } : {}),
                  },
                }
              : {}),
            ...(i18nKeyPrefixes.length > 0 ? { i18nKeyPrefixes } : {}),
          });
          if (auditRes.status === "failed") {
            throw new Error(`audit_ui_surface(${step.surfaceName}) failed (${auditRes.reasonCode})`);
          }
          const shotRes = await server.invoke(TOOL_NAMES.takeScreenshot, {
            sessionId,
            platform,
            ...(deviceId ? { deviceId } : {}),
            outputPath: shotAbs,
          });
          if (shotRes.status === "failed") {
            throw new Error(`take_screenshot(${step.surfaceName}) failed (${shotRes.reasonCode})`);
          }
          surfaces.push(classifyAuditSurface(step.surfaceName, auditRes.data, strictUi, shotRel, uiRel));
        }
      }
    } catch (err) {
      stepError = err instanceof Error ? err.message : String(err);
      const inspectRes = await server
        .invoke(TOOL_NAMES.inspectUi, {
          sessionId,
          platform,
          ...(deviceId ? { deviceId } : {}),
          outputPath: path.join(outputDir, "ui_tree", "failure_visible.json"),
          compact: true,
          maxNodes: 80,
        })
        .catch(() => null);
      if (inspectRes && inspectRes.status === "success") {
        visibleIdsAtFailure = extractVisibleIdsFromInspectData(inspectRes.data);
      }
      await server
        .invoke(TOOL_NAMES.takeScreenshot, {
          sessionId,
          platform,
          ...(deviceId ? { deviceId } : {}),
          outputPath: path.join(outputDir, "screenshots", "failure_visible.png"),
        })
        .catch(() => {});
    } finally {
      await server.invoke(TOOL_NAMES.endSession, { sessionId, artifacts: [] }).catch(() => {});
    }

    const totalBlocking = surfaces.reduce((sum, s) => sum + s.blocking, 0);
    const totalAdvisory = surfaces.reduce((sum, s) => sum + s.advisory, 0);
    const contactSheet = await emitCaptureContactSheet({
      emitRequested: options.emitContactSheet,
      imagePaths: surfaces
        .map((s) => s.screenshotRelPath)
        .filter((p): p is string => Boolean(p))
        .map((p) => path.join(outputDir, p)),
      outputDir,
      requestedPath: options.contactSheetPath,
      columns: options.contactSheetCols,
    });
    const axDoc = {
      platform,
      deviceId: deviceId ?? null,
      strictUi,
      provenance,
      surfaces,
      blocking: totalBlocking,
      advisory: totalAdvisory,
      passed: !stepError && totalBlocking === 0,
      ...(stepError ? { stepError } : {}),
      ...(visibleIdsAtFailure.length > 0 ? { visibleIdsAtFailure } : {}),
      ...(sandboxCleanups.length > 0 ? { sandboxCleanups } : {}),
      ...(contactSheet.contactSheetPath ? { contactSheetPath: contactSheet.contactSheetPath } : {}),
      stateStub: stateStubSummary,
    };
    writeFileSync(path.join(outputDir, "ax-audit.json"), `${JSON.stringify(axDoc, null, 2)}\n`, "utf-8");
    writeFileSync(
      path.join(outputDir, "visual-proof.md"),
      renderVisualProofMarkdown({
        platform,
        deviceId,
        appId,
        appearance,
        showcaseStatusBar,
        strictUi,
        outputDir,
        provenance,
        surfaces,
        stepError,
        visibleIdsAtFailure,
        passed: axDoc.passed,
        contactSheetPath: contactSheet.contactSheetPath, stateStub: stateStubSummary,
      }),
      "utf-8",
    );

    if (options.json) {
      console.log(JSON.stringify({ ...axDoc, outputDir }, null, 2));
    } else {
      console.log(
        `mobile-e2e-mcp capture — ${axDoc.passed ? "PASSED" : "FAILED"} (surfaces=${surfaces.length}, blocking=${totalBlocking}, advisory=${totalAdvisory})\n  outputDir: ${outputDir}${stepError ? `\n  error: ${stepError}` : ""}`,
      );
    }
    return axDoc.passed ? 0 : 1;
  };

  const runWithUiEnv = async () => {
    if (platform === "ios" && deviceId && (appearance || showcaseStatusBar || ensureEnglishKeyboard)) {
      return withSimUi(
        {
          repoRoot: cwd,
          deviceId,
          appearance,
          showcaseStatusBar,
          ensureEnglishKeyboard,
        },
        runCore,
      );
    }
    return runCore();
  };

  if (platform === "ios" && deviceId && lockSimulator) {
    return (deps.withSimulatorLock ?? withSimulatorLock)(deviceId, runWithUiEnv, {
      reason: "capture",
      repoRoot: cwd,
    });
  }
  return runWithUiEnv();
}
