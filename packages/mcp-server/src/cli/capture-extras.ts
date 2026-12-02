/**
 * Optional `capture` extras: contact-sheet emission and declarative state stub
 * seeding. Kept in a dedicated module so `capture-command.ts` stays thin.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { composeContactSheet } from "@mobile-e2e-mcp/adapter-vision";

export interface CaptureStateStub {
  env?: Record<string, string>;
  launchUrl?: string;
  clearState?: boolean;
  files?: Array<{ source: string; destination: string }>;
}

export interface CaptureExtrasFlags {
  emitContactSheet: boolean;
  contactSheetPath?: string;
  contactSheetCols?: number;
  stateStubRaw?: string;
}

export interface CaptureStateStubSummary {
  configured: boolean;
  envKeys: string[];
  launchUrl?: string;
  clearState: boolean;
  filesPlanned: number;
  filesCopied: number;
  dryRun: boolean;
}

export interface CaptureStateStubApplication {
  launchEnv: Record<string, string>;
  summary: CaptureStateStubSummary;
  error?: string;
}

export interface EmitCaptureContactSheetInput {
  emitRequested: boolean;
  imagePaths: string[];
  outputDir: string;
  requestedPath?: string;
  columns?: number;
  dryRun?: boolean;
}

export interface EmitCaptureContactSheetResult {
  contactSheetPath?: string;
  planned?: boolean;
  error?: string;
}

const EXTRA_FLAGS = new Set(["--emit-contact-sheet", "--contact-sheet-cols", "--state-stub"]);

function isFlagToken(value: string | undefined): boolean {
  return value === undefined || value.startsWith("-");
}

/** Parses the three optional capture-extras flags from a raw argv array. */
export function resolveCaptureExtrasFlags(args: readonly string[]): {
  flags: CaptureExtrasFlags;
  error?: string;
} {
  const flags: CaptureExtrasFlags = { emitContactSheet: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--emit-contact-sheet") {
      flags.emitContactSheet = true;
      const next = args[i + 1];
      if (!isFlagToken(next)) {
        flags.contactSheetPath = next;
        i += 1;
      }
    } else if (arg === "--contact-sheet-cols") {
      const next = args[i + 1];
      if (isFlagToken(next)) {
        return { flags, error: "--contact-sheet-cols requires a positive integer." };
      }
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 12) {
        return { flags, error: `Invalid --contact-sheet-cols "${next}". Expected 1..12.` };
      }
      flags.contactSheetCols = parsed;
      i += 1;
    } else if (arg === "--state-stub") {
      const next = args[i + 1];
      if (isFlagToken(next)) {
        return { flags, error: "--state-stub requires inline JSON or a path to a JSON file." };
      }
      flags.stateStubRaw = next;
      i += 1;
    }
  }
  return { flags };
}

/** True when an argv token belongs to the capture-extras flag family. */
export function isCaptureExtraFlag(arg: string): boolean {
  return EXTRA_FLAGS.has(arg);
}

/** Accepts inline JSON or a JSON file path and validates the state-stub schema. */
export function parseCaptureStateStubInput(rawOrPath: string, cwd: string): CaptureStateStub {
  const trimmed = rawOrPath.trim();
  if (!trimmed) throw new Error("State stub input must not be empty.");
  let parsed: unknown;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid inline state stub JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    const resolved = path.resolve(cwd, trimmed);
    if (!existsSync(resolved)) throw new Error(`State stub file not found: ${resolved}`);
    try {
      parsed = JSON.parse(readFileSync(resolved, "utf8"));
    } catch (err) {
      throw new Error(`Invalid state stub JSON at '${resolved}': ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("State stub must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  const stub: CaptureStateStub = {};

  if (obj.env !== undefined) {
    if (!obj.env || typeof obj.env !== "object" || Array.isArray(obj.env)) {
      throw new Error("State stub 'env' must be an object of string values.");
    }
    stub.env = {};
    for (const [key, value] of Object.entries(obj.env as Record<string, unknown>)) {
      if (typeof value !== "string") throw new Error(`State stub env '${key}' must be a string value.`);
      stub.env[key] = value;
    }
  }
  if (obj.launchUrl !== undefined) {
    if (typeof obj.launchUrl !== "string" || !obj.launchUrl.trim()) {
      throw new Error("State stub 'launchUrl' must be a non-empty string.");
    }
    stub.launchUrl = obj.launchUrl.trim();
  }
  if (obj.clearState !== undefined) {
    if (typeof obj.clearState !== "boolean") {
      throw new Error("State stub 'clearState' must be a boolean.");
    }
    stub.clearState = obj.clearState;
  }
  if (obj.files !== undefined) {
    if (!Array.isArray(obj.files)) throw new Error("State stub 'files' must be an array.");
    stub.files = [];
    for (const entry of obj.files) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("State stub 'files' entries must be objects.");
      }
      const file = entry as Record<string, unknown>;
      if (typeof file.source !== "string" || !file.source.trim() || typeof file.destination !== "string" || !file.destination.trim()) {
        throw new Error("State stub file entry must specify non-empty 'source' and 'destination' strings.");
      }
      stub.files.push({ source: file.source.trim(), destination: file.destination.trim() });
    }
  }
  return stub;
}

/** Merges stub env and performs file copies in live mode; dry-run only records. */
export function applyCaptureStateStub(
  stub: CaptureStateStub | undefined,
  cwd: string,
  dryRun: boolean,
  baseLaunchEnv: Record<string, string> = {},
): CaptureStateStubApplication {
  const summary: CaptureStateStubSummary = {
    configured: Boolean(stub),
    envKeys: Object.keys(stub?.env ?? {}).sort(),
    ...(stub?.launchUrl ? { launchUrl: stub.launchUrl } : {}),
    clearState: Boolean(stub?.clearState),
    filesPlanned: stub?.files?.length ?? 0,
    filesCopied: 0,
    dryRun,
  };
  const launchEnv = { ...baseLaunchEnv, ...(stub?.env ?? {}) };
  if (!stub || dryRun) return { launchEnv, summary };

  for (const file of stub.files ?? []) {
    const source = path.resolve(cwd, file.source);
    const destination = path.resolve(cwd, file.destination);
    if (!existsSync(source)) {
      return { launchEnv, summary, error: `State stub source file not found: ${source}` };
    }
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    summary.filesCopied += 1;
  }
  return { launchEnv, summary };
}

/** Parses, applies, and summarizes a state stub in one bounded step. */
export function prepareCaptureStateStub(
  raw: string | undefined,
  cwd: string,
  dryRun: boolean,
  baseLaunchEnv: Record<string, string>,
): CaptureStateStubApplication {
  try {
    const stub = raw ? parseCaptureStateStubInput(raw, cwd) : undefined;
    return applyCaptureStateStub(stub, cwd, dryRun, baseLaunchEnv);
  } catch (err) {
    return {
      launchEnv: { ...baseLaunchEnv },
      summary: {
        configured: false, envKeys: [], clearState: false,
        filesPlanned: 0, filesCopied: 0, dryRun,
      },
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Composes a PNG contact sheet from captured screenshots when requested. */
export async function emitCaptureContactSheet(
  input: EmitCaptureContactSheetInput,
): Promise<EmitCaptureContactSheetResult> {
  if (!input.emitRequested) return {};
  const outputPath = input.requestedPath
    ? path.resolve(input.outputDir, input.requestedPath)
    : path.join(input.outputDir, "contact-sheet.png");
  if (input.dryRun) {
    return { contactSheetPath: outputPath, planned: true };
  }
  const images = input.imagePaths.filter((imagePath) => existsSync(imagePath));
  if (images.length === 0) return {};
  try {
    await composeContactSheet(images.map((imagePath) => ({ imagePath })), {
      outputPath,
      ...(input.columns !== undefined ? { columns: input.columns } : {}),
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  return { contactSheetPath: outputPath };
}
