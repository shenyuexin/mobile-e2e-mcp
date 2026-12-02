import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import type {
  VerifyStepProbeCheck,
  VerifyStepProbeSpec as WatchdogStepProbeSpec,
} from "./verify-watchdog.js";

export type VerifyProbeOp = "lte" | "lt" | "gte" | "gt" | "eq" | "neq" | "exists";
export type VerifyProbePhase = "preflight" | "verify" | "teardown" | "all";
export type VerifyProbeMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export type VerifyProbeAggregateMode = "last" | "median" | "max" | "min" | "p90";
export type VerifyProbeRatchetMode = "additive" | "max_of";

export interface VerifyProbeRatchetDetail {
  path: string;
  base: number;
  current: number;
  limit: number;
  factor: number;
  minAbsDelta?: number;
  mode: VerifyProbeRatchetMode;
  regressed: boolean;
}

export interface PerfRatchetTolerance {
  factor: number;
  minAbsDelta: number;
}

export interface PerfRatchetResult {
  enabled: boolean;
  baselineFound: boolean;
  passed: boolean;
  comparedCount: number;
  regressions: Array<{
    metric: string;
    base: number;
    current: number;
    limit: number;
    message: string;
  }>;
  details: Record<
    string,
    {
      base: number;
      current: number;
      limit: number;
      regressed: boolean;
    }
  >;
}

export interface PerfBaselineMetadata {
  target?: string;
  deviceName?: string;
  osVersion?: string;
  disclaimer?: string;
}

export interface PerfBaselineDocument {
  schemaVersion: "e2e-perf-baseline/v1";
  updatedAt: string;
  target?: string;
  disclaimer?: string;
  trustedFieldsOnly: boolean;
  forbiddenFieldsExcluded?: string[];
  metadata?: PerfBaselineMetadata;
  metrics: Record<string, number | string | boolean | null>;
}

export interface VerifyProbeAssertion {
  path: string;
  op: VerifyProbeOp;
  value?: number | string | boolean;
  maxRatioOfBaseline?: number;
  baselineMargin?: number;
  minAbsDelta?: number;
  ratchetMode?: VerifyProbeRatchetMode;
}

export interface VerifyProbeDefinition {
  name: string;
  url: string;
  method?: VerifyProbeMethod;
  headers?: Record<string, string>;
  body?: unknown;
  phase?: VerifyProbePhase;
  timeoutMs?: number;
  pollUntilMatch?: boolean;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
  samples?: number;
  sampleIntervalMs?: number;
  aggregate?: VerifyProbeAggregateMode;
  forbiddenFields?: string[];
  assertions?: VerifyProbeAssertion[];
}

export interface VerifyProbeConfigFile {
  baselinePath?: string;
  updateBaseline?: boolean;
  baselineMetadata?: PerfBaselineMetadata;
  forbiddenFields?: string[];
  probes: VerifyProbeDefinition[];
  /** Step-phase watchdog specs. Backwards compatible: absent when unused. */
  stepProbes?: WatchdogStepProbeSpec[];
}

export interface VerifyProbeResultEntry {
  name: string;
  url: string;
  phase?: VerifyProbePhase;
  status: "passed" | "failed" | "skipped_dry_run";
  httpStatus?: number;
  durationMs: number;
  attempts?: number;
  sampleCount?: number;
  aggregateMode?: VerifyProbeAggregateMode;
  rawJsonRelPath?: string;
  metrics: Record<string, number | string | boolean | null>;
  ratchetDetails?: VerifyProbeRatchetDetail[];
  failures: string[];
}

export interface VerifyProbesSummary {
  enabled: boolean;
  status: "passed" | "failed" | "skipped_dry_run" | "skipped";
  total: number;
  passed: number;
  failed: number;
  baselinePath?: string;
  baselineUpdated?: boolean;
  entries: VerifyProbeResultEntry[];
}

export interface VerifyProbeRequestOptions {
  method?: VerifyProbeMethod;
  headers?: Record<string, string>;
  body?: string;
}

export type FetchProbeFn = (
  url: string,
  timeoutMs: number,
  requestOptions?: VerifyProbeRequestOptions,
) => Promise<{ ok: boolean; status: number; bodyText: string; error?: string }>;

const VALID_PROBE_OPS = new Set<VerifyProbeOp>(["lte", "lt", "gte", "gt", "eq", "neq", "exists"]);
const VALID_PROBE_PHASES = new Set<VerifyProbePhase>(["preflight", "verify", "teardown", "all"]);
const VALID_PROBE_METHODS = new Set<VerifyProbeMethod>(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const VALID_AGGREGATE_MODES = new Set<VerifyProbeAggregateMode>(["last", "median", "max", "min", "p90"]);
const VALID_RATCHET_MODES = new Set<VerifyProbeRatchetMode>(["additive", "max_of"]);
const VALID_STEP_PROBE_CHECKS = new Set<VerifyStepProbeCheck>([
  "ui-tree",
  "logcat",
  "syslog",
  "perf",
  "hang",
]);
const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const DEFAULT_POLL_INTERVAL_MS = 350;
const DEFAULT_SAMPLE_INTERVAL_MS = 200;
const MAX_SAMPLES = 25;

function slugifyProbeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "probe";
}

function toRelOrPosix(baseDir: string, targetPath: string): string {
  return path.relative(baseDir, targetPath).split(path.sep).join("/");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * Finds and returns an available ephemeral local TCP port inside `[startPort, endPort]`.
 */
export async function allocateFreeLocalPort(
  startPort = 8091,
  endPort = 8190,
  host = "127.0.0.1",
): Promise<number> {
  const from = Math.max(1, Math.floor(startPort));
  const to = Math.max(from, Math.floor(endPort));
  for (let port = from; port <= to; port += 1) {
    const available = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.unref();
      server.once("error", () => {
        resolve(false);
      });
      server.listen(port, host, () => {
        server.close(() => resolve(true));
      });
    });
    if (available) {
      return port;
    }
  }
  throw new Error(`No free local TCP port found in range ${from}-${to} on ${host}.`);
}

/**
 * Returns true when `urlStr` points to loopback or private RFC1918 / mDNS local network HTTP(S),
 * which must bypass ambient proxy env vars (`HTTP_PROXY`/`ALL_PROXY`).
 */
export function isDirectLanOrLoopbackHttp(urlStr: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const hostname = parsed.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".local")
  ) {
    return true;
  }
  if (/^127\./.test(hostname) || /^10\./.test(hostname) || /^192\.168\./.test(hostname)) {
    return true;
  }
  const match172 = /^172\.(\d+)\./.exec(hostname);
  if (match172) {
    const secondOctet = Number(match172[1]);
    return Number.isInteger(secondOctet) && secondOctet >= 16 && secondOctet <= 31;
  }
  return false;
}

/** Substitutes `${varName}` tokens using the provided variable map. */
export function resolveProbeTemplate(
  template: string,
  variables: Record<string, string | number | boolean | undefined>,
  options?: { throwOnMissing?: boolean },
): string {
  return template.replace(/\$\{([a-zA-Z0-9_.-]+)\}/g, (fullMatch, key: string) => {
    const val = variables[key];
    if (val === undefined) {
      if (options?.throwOnMissing) {
        throw new Error(`Unresolved probe template variable "\${${key}}".`);
      }
      return fullMatch;
    }
    return String(val);
  });
}

function resolveProbeValueTemplates(
  value: unknown,
  variables: Record<string, string | number | boolean | undefined>,
): unknown {
  if (typeof value === "string") {
    return resolveProbeTemplate(value, variables);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveProbeValueTemplates(item, variables));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveProbeValueTemplates(v, variables);
    }
    return out;
  }
  return value;
}

/** Sends a direct HTTP/HTTPS request via `node:http`/`node:https` with zero proxy inheritance. */
export async function directHttpRequest(
  urlStr: string,
  timeoutMs: number,
  requestOptions?: VerifyProbeRequestOptions,
): Promise<{ ok: boolean; status: number; bodyText: string; error?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      bodyText: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const client = parsed.protocol === "https:" ? https : http;
  const method = requestOptions?.method ?? "GET";
  const headers: Record<string, string> = { ...(requestOptions?.headers ?? {}) };
  const body = requestOptions?.body;
  if (body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
    headers["Content-Length"] = String(Buffer.byteLength(body, "utf8"));
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: boolean; status: number; bodyText: string; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const req = client.request(
      parsed,
      {
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          const bodyText = Buffer.concat(chunks).toString("utf8");
          finish({
            ok: status >= 200 && status < 300,
            status,
            bodyText,
          });
        });
        res.on("error", (err) => {
          finish({
            ok: false,
            status: res.statusCode ?? 0,
            bodyText: "",
            error: err.message,
          });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => {
      finish({
        ok: false,
        status: 0,
        bodyText: "",
        error: err.message,
      });
    });

    if (body !== undefined) {
      req.write(body, "utf8");
    }
    req.end();
  });
}

/** Resolves a dot-separated field path (with optional numeric array indices) inside parsed JSON. */
export function resolveJsonDotPath(payload: unknown, dotPath: string): unknown {
  if (!dotPath) return undefined;
  const parts = dotPath.split(".");
  let cursor: unknown = payload;
  for (const part of parts) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(part)) return undefined;
      cursor = cursor[Number(part)];
      continue;
    }
    if (typeof cursor === "object") {
      cursor = (cursor as Record<string, unknown>)[part];
      continue;
    }
    return undefined;
  }
  return cursor;
}

function validateStringList(raw: unknown, label: string): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`${label} must be an array of non-empty strings.`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new Error(`${label} entries must be non-empty strings.`);
    }
    out.push(item.trim());
  }
  return out;
}

function validateUrlOrTemplate(urlStr: string, probeName: string): void {
  const placeholderExpanded = urlStr.replace(/\$\{[a-zA-Z0-9_.-]+\}/g, "8091");
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(placeholderExpanded);
  } catch {
    throw new Error(`Probe "${probeName}" has invalid URL "${urlStr}".`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Probe "${probeName}" URL must use http:// or https:// (got "${parsedUrl.protocol}").`);
  }
}

/** Parses a single step-watchdog spec from raw probe config JSON. */
function parseStepProbeSpec(
  raw: Record<string, unknown>,
  label: string,
  configPath: string,
): WatchdogStepProbeSpec {
  const checksRaw = raw.checks;
  if (!Array.isArray(checksRaw) || checksRaw.length === 0) {
    throw new Error(`Step probe "${label}" in "${configPath}" must specify a non-empty "checks" array.`);
  }
  const checks: VerifyStepProbeCheck[] = [];
  for (const check of checksRaw) {
    if (typeof check !== "string" || !VALID_STEP_PROBE_CHECKS.has(check as VerifyStepProbeCheck)) {
      throw new Error(`Step probe "${label}" has invalid check "${String(check)}".`);
    }
    checks.push(check as VerifyStepProbeCheck);
  }

  const readPositive = (key: "settleMs" | "timeoutMs"): number | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`Step probe "${label}" ${key} must be a non-negative finite number.`);
    }
    return Math.floor(value);
  };
  const stepIndexRaw = raw.stepIndex;
  if (
    stepIndexRaw !== undefined &&
    (typeof stepIndexRaw !== "number" || !Number.isInteger(stepIndexRaw) || stepIndexRaw < 0)
  ) {
    throw new Error(`Step probe "${label}" stepIndex must be a non-negative integer.`);
  }

  const spec: WatchdogStepProbeSpec = { checks };
  if (typeof raw.id === "string" && raw.id.trim()) spec.id = raw.id.trim();
  if (typeof stepIndexRaw === "number") spec.stepIndex = stepIndexRaw;
  if (typeof raw.stepName === "string" && raw.stepName.trim()) spec.stepName = raw.stepName.trim();
  if (typeof raw.stepAction === "string" && raw.stepAction.trim()) spec.stepAction = raw.stepAction.trim();
  const settleMs = readPositive("settleMs");
  if (settleMs !== undefined) spec.settleMs = settleMs;
  const timeoutMs = readPositive("timeoutMs");
  if (timeoutMs !== undefined && timeoutMs > 0) spec.timeoutMs = timeoutMs;
  if (typeof raw.logPattern === "string" && raw.logPattern.trim()) spec.logPattern = raw.logPattern.trim();
  spec.phase = "step";
  return spec;
}

/** Loads and validates a `verify` custom HTTP probe config JSON file. */
export function loadProbeConfig(configPath: string, cwd: string): VerifyProbeConfigFile {
  const resolved = path.resolve(cwd, configPath);
  if (!existsSync(resolved)) {
    throw new Error(`Probe config file not found: ${resolved}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolved, "utf-8"));
  } catch (err) {
    throw new Error(`Invalid JSON in probe config "${resolved}": ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Probe config "${resolved}" must be a JSON object.`);
  }
  const obj = parsed as Record<string, unknown>;
  const hasStepProbesOnly =
    Array.isArray(obj.stepProbes) && obj.stepProbes.length > 0 && !Array.isArray(obj.probes);
  if ((!Array.isArray(obj.probes) || obj.probes.length === 0) && !hasStepProbesOnly) {
    throw new Error(`Probe config "${resolved}" must specify a non-empty "probes" or "stepProbes" array.`);
  }

  const rootForbiddenFields = validateStringList(obj.forbiddenFields, `Config "${resolved}" forbiddenFields`);
  let baselineMetadata: PerfBaselineMetadata | undefined;
  if (obj.baselineMetadata !== undefined) {
    if (!obj.baselineMetadata || typeof obj.baselineMetadata !== "object" || Array.isArray(obj.baselineMetadata)) {
      throw new Error(`Config "${resolved}" baselineMetadata must be an object.`);
    }
    const metaRaw = obj.baselineMetadata as Record<string, unknown>;
    const parsedMeta: PerfBaselineMetadata = {};
    for (const field of ["target", "deviceName", "osVersion", "disclaimer"] as const) {
      if (metaRaw[field] !== undefined) {
        if (typeof metaRaw[field] !== "string") {
          throw new Error(`Config "${resolved}" baselineMetadata.${field} must be a string.`);
        }
        parsedMeta[field] = metaRaw[field].trim();
      }
    }
    if (Object.keys(parsedMeta).length > 0) {
      baselineMetadata = parsedMeta;
    }
  }

  const probes: VerifyProbeDefinition[] = [];
  const stepProbes: WatchdogStepProbeSpec[] = [];
  const seenNames = new Set<string>();
  const probesRaw: unknown[] = Array.isArray(obj.probes) ? (obj.probes as unknown[]) : [];
  for (let i = 0; i < probesRaw.length; i += 1) {
    const rawProbe = probesRaw[i];
    if (!rawProbe || typeof rawProbe !== "object" || Array.isArray(rawProbe)) {
      throw new Error(`Probe entry probes[${i}] in "${resolved}" must be an object.`);
    }
    const probe = rawProbe as Record<string, unknown>;
    const name = typeof probe.name === "string" ? probe.name.trim() : "";
    if (!name) {
      throw new Error(`Probe entry probes[${i}] in "${resolved}" is missing a valid "name".`);
    }
    if (seenNames.has(name)) {
      throw new Error(`Duplicate probe name "${name}" in "${resolved}".`);
    }
    seenNames.add(name);

    // `phase: "step"`, `step`, or `onStep` mark a step-phase watchdog probe.
    // These carry no HTTP URL and are parsed into the stepProbes collection,
    // leaving existing post/preflight/verify/teardown probes untouched.
    const stepTarget = probe.step ?? probe.onStep;
    if (probe.phase === "step" || stepTarget !== undefined) {
      const stepSource =
        stepTarget && typeof stepTarget === "object" && !Array.isArray(stepTarget)
          ? { ...(stepTarget as Record<string, unknown>), ...probe }
          : { ...probe, stepName: typeof stepTarget === "string" ? stepTarget : probe.stepName };
      stepProbes.push(parseStepProbeSpec(stepSource, name, resolved));
      continue;
    }

    const urlStr = typeof probe.url === "string" ? probe.url.trim() : "";
    validateUrlOrTemplate(urlStr, name);

    let method: VerifyProbeMethod | undefined;
    if (probe.method !== undefined) {
      if (typeof probe.method !== "string" || !VALID_PROBE_METHODS.has(probe.method.toUpperCase() as VerifyProbeMethod)) {
        throw new Error(`Probe "${name}" has unsupported HTTP method "${String(probe.method)}".`);
      }
      method = probe.method.toUpperCase() as VerifyProbeMethod;
    }

    let headers: Record<string, string> | undefined;
    if (probe.headers !== undefined) {
      if (!probe.headers || typeof probe.headers !== "object" || Array.isArray(probe.headers)) {
        throw new Error(`Probe "${name}" headers must be an object of string values.`);
      }
      headers = {};
      for (const [k, v] of Object.entries(probe.headers)) {
        if (typeof v !== "string") {
          throw new Error(`Probe "${name}" header "${k}" must have a string value.`);
        }
        headers[k] = v;
      }
    }

    let phase: VerifyProbePhase | undefined;
    if (probe.phase !== undefined) {
      if (typeof probe.phase !== "string" || !VALID_PROBE_PHASES.has(probe.phase as VerifyProbePhase)) {
        throw new Error(`Probe "${name}" has invalid phase "${String(probe.phase)}".`);
      }
      phase = probe.phase as VerifyProbePhase;
    }

    let timeoutMs: number | undefined;
    if (probe.timeoutMs !== undefined) {
      if (typeof probe.timeoutMs !== "number" || !Number.isFinite(probe.timeoutMs) || probe.timeoutMs <= 0) {
        throw new Error(`Probe "${name}" timeoutMs must be a positive finite number.`);
      }
      timeoutMs = Math.floor(probe.timeoutMs);
    }

    if (probe.pollUntilMatch !== undefined && typeof probe.pollUntilMatch !== "boolean") {
      throw new Error(`Probe "${name}" pollUntilMatch must be a boolean.`);
    }

    let pollTimeoutMs: number | undefined;
    if (probe.pollTimeoutMs !== undefined) {
      if (typeof probe.pollTimeoutMs !== "number" || !Number.isFinite(probe.pollTimeoutMs) || probe.pollTimeoutMs <= 0) {
        throw new Error(`Probe "${name}" pollTimeoutMs must be a positive finite number.`);
      }
      pollTimeoutMs = Math.floor(probe.pollTimeoutMs);
    }

    let pollIntervalMs: number | undefined;
    if (probe.pollIntervalMs !== undefined) {
      if (typeof probe.pollIntervalMs !== "number" || !Number.isFinite(probe.pollIntervalMs) || probe.pollIntervalMs < 0) {
        throw new Error(`Probe "${name}" pollIntervalMs must be a non-negative finite number.`);
      }
      pollIntervalMs = Math.floor(probe.pollIntervalMs);
    }

    let samples: number | undefined;
    if (probe.samples !== undefined) {
      if (typeof probe.samples !== "number" || !Number.isInteger(probe.samples) || probe.samples < 1 || probe.samples > MAX_SAMPLES) {
        throw new Error(`Probe "${name}" samples must be an integer between 1 and ${MAX_SAMPLES}.`);
      }
      samples = probe.samples;
    }

    let sampleIntervalMs: number | undefined;
    if (probe.sampleIntervalMs !== undefined) {
      if (typeof probe.sampleIntervalMs !== "number" || !Number.isFinite(probe.sampleIntervalMs) || probe.sampleIntervalMs < 0) {
        throw new Error(`Probe "${name}" sampleIntervalMs must be a non-negative finite number.`);
      }
      sampleIntervalMs = Math.floor(probe.sampleIntervalMs);
    }

    let aggregate: VerifyProbeAggregateMode | undefined;
    if (probe.aggregate !== undefined) {
      if (typeof probe.aggregate !== "string" || !VALID_AGGREGATE_MODES.has(probe.aggregate as VerifyProbeAggregateMode)) {
        throw new Error(`Probe "${name}" has unsupported aggregate mode "${String(probe.aggregate)}".`);
      }
      aggregate = probe.aggregate as VerifyProbeAggregateMode;
    }

    const forbiddenFields = validateStringList(probe.forbiddenFields, `Probe "${name}" forbiddenFields`);

    const assertions: VerifyProbeAssertion[] = [];
    if (probe.assertions !== undefined) {
      if (!Array.isArray(probe.assertions)) {
        throw new Error(`Probe "${name}" assertions must be an array.`);
      }
      for (let j = 0; j < probe.assertions.length; j += 1) {
        const rawAssert = probe.assertions[j];
        if (!rawAssert || typeof rawAssert !== "object" || Array.isArray(rawAssert)) {
          throw new Error(`Probe "${name}" assertions[${j}] must be an object.`);
        }
        const a = rawAssert as Record<string, unknown>;
        const dotPath = typeof a.path === "string" ? a.path.trim() : "";
        const op = typeof a.op === "string" ? a.op : "";
        if (!dotPath) {
          throw new Error(`Probe "${name}" assertions[${j}] requires a non-empty "path".`);
        }
        if (!VALID_PROBE_OPS.has(op as VerifyProbeOp)) {
          throw new Error(`Probe "${name}" assertions[${j}] has unsupported op "${op}".`);
        }
        if (op !== "exists" && a.value === undefined && a.maxRatioOfBaseline === undefined) {
          throw new Error(`Probe "${name}" assertions[${j}] requires "value" or "maxRatioOfBaseline".`);
        }
        if (a.maxRatioOfBaseline !== undefined && (typeof a.maxRatioOfBaseline !== "number" || !Number.isFinite(a.maxRatioOfBaseline) || a.maxRatioOfBaseline <= 0)) {
          throw new Error(`Probe "${name}" assertions[${j}] maxRatioOfBaseline must be a positive number.`);
        }
        if (a.baselineMargin !== undefined && (typeof a.baselineMargin !== "number" || !Number.isFinite(a.baselineMargin) || a.baselineMargin < 0)) {
          throw new Error(`Probe "${name}" assertions[${j}] baselineMargin must be a non-negative number.`);
        }
        if (a.minAbsDelta !== undefined && (typeof a.minAbsDelta !== "number" || !Number.isFinite(a.minAbsDelta) || a.minAbsDelta < 0)) {
          throw new Error(`Probe "${name}" assertions[${j}] minAbsDelta must be a non-negative number.`);
        }
        if (a.ratchetMode !== undefined && (typeof a.ratchetMode !== "string" || !VALID_RATCHET_MODES.has(a.ratchetMode as VerifyProbeRatchetMode))) {
          throw new Error(`Probe "${name}" assertions[${j}] ratchetMode must be "additive" or "max_of".`);
        }
        assertions.push({
          path: dotPath,
          op: op as VerifyProbeOp,
          ...(a.value !== undefined ? { value: a.value as number | string | boolean } : {}),
          ...(typeof a.maxRatioOfBaseline === "number" ? { maxRatioOfBaseline: a.maxRatioOfBaseline } : {}),
          ...(typeof a.baselineMargin === "number" ? { baselineMargin: a.baselineMargin } : {}),
          ...(typeof a.minAbsDelta === "number" ? { minAbsDelta: a.minAbsDelta } : {}),
          ...(typeof a.ratchetMode === "string" ? { ratchetMode: a.ratchetMode as VerifyProbeRatchetMode } : {}),
        });
      }
    }

    probes.push({
      name,
      url: urlStr,
      ...(method ? { method } : {}),
      ...(headers ? { headers } : {}),
      ...(probe.body !== undefined ? { body: probe.body } : {}),
      ...(phase ? { phase } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(probe.pollUntilMatch !== undefined ? { pollUntilMatch: probe.pollUntilMatch } : {}),
      ...(pollTimeoutMs !== undefined ? { pollTimeoutMs } : {}),
      ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
      ...(samples !== undefined ? { samples } : {}),
      ...(sampleIntervalMs !== undefined ? { sampleIntervalMs } : {}),
      ...(aggregate ? { aggregate } : {}),
      ...(forbiddenFields ? { forbiddenFields } : {}),
      ...(assertions.length > 0 ? { assertions } : {}),
    });
  }

  if (Array.isArray(obj.stepProbes)) {
    for (let i = 0; i < obj.stepProbes.length; i += 1) {
      const raw = obj.stepProbes[i];
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error(`Step probe entry stepProbes[${i}] in "${resolved}" must be an object.`);
      }
      const stepId = typeof (raw as Record<string, unknown>).id === "string"
        ? String((raw as Record<string, unknown>).id)
        : `stepProbes[${i}]`;
      stepProbes.push(parseStepProbeSpec(raw as Record<string, unknown>, stepId, resolved));
    }
  }

  return {
    ...(typeof obj.baselinePath === "string" && obj.baselinePath.trim().length > 0
      ? { baselinePath: obj.baselinePath.trim() }
      : {}),
    ...(typeof obj.updateBaseline === "boolean" ? { updateBaseline: obj.updateBaseline } : {}),
    ...(baselineMetadata ? { baselineMetadata } : {}),
    ...(rootForbiddenFields ? { forbiddenFields: rootForbiddenFields } : {}),
    probes,
    ...(stepProbes.length > 0 ? { stepProbes } : {}),
  };
}

function aggregateNumericValues(values: number[], mode: VerifyProbeAggregateMode): number {
  if (values.length === 0) return Number.NaN;
  if (mode === "last" || values.length === 1) {
    return values[values.length - 1] ?? Number.NaN;
  }
  const sorted = [...values].sort((a, b) => a - b);
  if (mode === "min") return sorted[0]!;
  if (mode === "max") return sorted[sorted.length - 1]!;
  if (mode === "median") {
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.9) - 1));
  return sorted[index]!;
}

function evaluateSingleAssertionValue(
  assertion: VerifyProbeAssertion,
  actual: unknown,
  baselineMetrics?: Record<string, number | string | boolean | null>,
): { failures: string[]; ratchetDetail?: VerifyProbeRatchetDetail } {
  const failures: string[] = [];
  let ratchetDetail: VerifyProbeRatchetDetail | undefined;
  if (assertion.op === "exists") {
    if (actual === undefined || actual === null) {
      failures.push(`${assertion.path}: expected value to exist`);
    }
    return { failures };
  }

  if (assertion.value !== undefined) {
    if (assertion.op === "eq" && actual !== assertion.value) {
      failures.push(`${assertion.path}: expected === ${JSON.stringify(assertion.value)}, got ${JSON.stringify(actual)}`);
    } else if (assertion.op === "neq" && actual === assertion.value) {
      failures.push(`${assertion.path}: expected !== ${JSON.stringify(assertion.value)}`);
    } else if (assertion.op === "lte" || assertion.op === "lt" || assertion.op === "gte" || assertion.op === "gt") {
      if (typeof actual !== "number" || !Number.isFinite(actual) || typeof assertion.value !== "number") {
        failures.push(`${assertion.path}: expected finite numeric value for "${assertion.op}", got ${JSON.stringify(actual)}`);
      } else {
        const ok =
          assertion.op === "lte"
            ? actual <= assertion.value
            : assertion.op === "lt"
              ? actual < assertion.value
              : assertion.op === "gte"
                ? actual >= assertion.value
                : actual > assertion.value;
        if (!ok) {
          failures.push(`${assertion.path}: ${actual} failed ${assertion.op} ${assertion.value}`);
        }
      }
    }
  }

  if (assertion.maxRatioOfBaseline !== undefined && baselineMetrics && assertion.path in baselineMetrics) {
    const baseVal = baselineMetrics[assertion.path];
    if (typeof actual === "number" && Number.isFinite(actual) && typeof baseVal === "number" && Number.isFinite(baseVal)) {
      const mode: VerifyProbeRatchetMode =
        assertion.ratchetMode ?? (assertion.minAbsDelta !== undefined ? "max_of" : "additive");
      const absDelta = mode === "max_of"
        ? (assertion.minAbsDelta ?? assertion.baselineMargin ?? 0)
        : (assertion.baselineMargin ?? 0);
      const rawLimit = mode === "max_of"
        ? Math.max(baseVal * assertion.maxRatioOfBaseline, baseVal + absDelta)
        : baseVal * assertion.maxRatioOfBaseline + absDelta;
      const limit = Math.round(rawLimit * 1000) / 1000;
      const regressed = actual > limit;
      ratchetDetail = {
        path: assertion.path,
        base: baseVal,
        current: actual,
        limit,
        factor: assertion.maxRatioOfBaseline,
        ...(absDelta > 0 ? { minAbsDelta: absDelta } : {}),
        mode,
        regressed,
      };
      if (regressed) {
        failures.push(
          mode === "max_of"
            ? `${assertion.path}: ${actual} exceeded dual-bound ratchet max(${baseVal}*${assertion.maxRatioOfBaseline}, ${baseVal}+${absDelta}) = ${limit}`
            : `${assertion.path}: ${actual} exceeded baseline ratchet (${baseVal} * ${assertion.maxRatioOfBaseline} + ${absDelta} = ${limit})`,
        );
      }
    }
  }
  return { failures, ...(ratchetDetail ? { ratchetDetail } : {}) };
}

/** Evaluates configured assertions, forbidden fields, and baseline ratchets against a single probe payload. */
export function evaluateProbeAssertions(
  payload: unknown,
  assertions: VerifyProbeAssertion[],
  baselineMetrics?: Record<string, number | string | boolean | null>,
  forbiddenFields?: string[],
): {
  metrics: Record<string, number | string | boolean | null>;
  failures: string[];
  ratchetDetails?: VerifyProbeRatchetDetail[];
} {
  const metrics: Record<string, number | string | boolean | null> = {};
  const failures: string[] = [];
  const ratchetDetails: VerifyProbeRatchetDetail[] = [];

  for (const fieldPath of forbiddenFields ?? []) {
    const value = resolveJsonDotPath(payload, fieldPath);
    if (value !== undefined && value !== null) {
      failures.push(`${fieldPath}: forbidden field present (${JSON.stringify(value)})`);
    }
  }

  for (const assertion of assertions) {
    const actual = resolveJsonDotPath(payload, assertion.path);
    if (
      actual === null ||
      typeof actual === "number" ||
      typeof actual === "string" ||
      typeof actual === "boolean"
    ) {
      metrics[assertion.path] = actual;
    }
    const evaluated = evaluateSingleAssertionValue(assertion, actual, baselineMetrics);
    failures.push(...evaluated.failures);
    if (evaluated.ratchetDetail) {
      ratchetDetails.push(evaluated.ratchetDetail);
    }
  }

  return {
    metrics,
    failures,
    ...(ratchetDetails.length > 0 ? { ratchetDetails } : {}),
  };
}

function evaluateSampledProbeAssertions(
  payloads: unknown[],
  assertions: VerifyProbeAssertion[],
  aggregateMode: VerifyProbeAggregateMode,
  baselineMetrics?: Record<string, number | string | boolean | null>,
  forbiddenFields?: string[],
): {
  metrics: Record<string, number | string | boolean | null>;
  failures: string[];
  ratchetDetails?: VerifyProbeRatchetDetail[];
} {
  if (payloads.length <= 1 || aggregateMode === "last") {
    return evaluateProbeAssertions(payloads[payloads.length - 1], assertions, baselineMetrics, forbiddenFields);
  }

  const metrics: Record<string, number | string | boolean | null> = {};
  const failures: string[] = [];
  const ratchetDetails: VerifyProbeRatchetDetail[] = [];
  for (let i = 0; i < payloads.length; i += 1) {
    for (const fieldPath of forbiddenFields ?? []) {
      const value = resolveJsonDotPath(payloads[i], fieldPath);
      if (value !== undefined && value !== null) {
        failures.push(`sample[${i}] ${fieldPath}: forbidden field present (${JSON.stringify(value)})`);
      }
    }
  }

  for (const assertion of assertions) {
    const rawValues = payloads.map((payload) => resolveJsonDotPath(payload, assertion.path));
    const numericValues = rawValues.filter((val): val is number => typeof val === "number" && Number.isFinite(val));
    const actual =
      numericValues.length === payloads.length
        ? aggregateNumericValues(numericValues, aggregateMode)
        : rawValues[rawValues.length - 1];
    if (
      actual === null ||
      typeof actual === "number" ||
      typeof actual === "string" ||
      typeof actual === "boolean"
    ) {
      metrics[assertion.path] = actual;
    }
    const evaluated = evaluateSingleAssertionValue(assertion, actual, baselineMetrics);
    failures.push(...evaluated.failures);
    if (evaluated.ratchetDetail) {
      ratchetDetails.push(evaluated.ratchetDetail);
    }
  }

  return {
    metrics,
    failures,
    ...(ratchetDetails.length > 0 ? { ratchetDetails } : {}),
  };
}

/** Default probe transport bypassing ambient proxy environment variables via direct `node:http`/`node:https`. */
export const defaultFetchProbe: FetchProbeFn = async (url, timeoutMs, requestOptions) => {
  if (isDirectLanOrLoopbackHttp(url) || requestOptions?.method || requestOptions?.headers || requestOptions?.body !== undefined) {
    return directHttpRequest(url, timeoutMs, requestOptions);
  }
  return directHttpRequest(url, timeoutMs, requestOptions);
};

function buildProbeRequestOptions(
  probe: VerifyProbeDefinition,
  variables: Record<string, string | number | boolean | undefined>,
): VerifyProbeRequestOptions | undefined {
  const hasCustomFields =
    probe.method !== undefined || probe.headers !== undefined || probe.body !== undefined;
  if (!hasCustomFields) {
    return undefined;
  }
  const headers: Record<string, string> = {};
  if (probe.headers) {
    for (const [key, val] of Object.entries(probe.headers)) {
      headers[key] = resolveProbeTemplate(val, variables);
    }
  }
  let serializedBody: string | undefined;
  if (probe.body !== undefined) {
    const resolvedBody = resolveProbeValueTemplates(probe.body, variables);
    if (typeof resolvedBody === "string") {
      serializedBody = resolvedBody;
    } else {
      serializedBody = JSON.stringify(resolvedBody);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
  }
  return {
    ...(probe.method ? { method: probe.method } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(serializedBody !== undefined ? { body: serializedBody } : {}),
  };
}

export async function executeVerifyProbes(params: {
  config: VerifyProbeConfigFile;
  cwd: string;
  outputDirAbs: string;
  dryRun: boolean;
  updateBaseline?: boolean;
  fetchProbe?: FetchProbeFn;
  phase?: VerifyProbePhase;
  variables?: Record<string, string | number | boolean | undefined>;
}): Promise<VerifyProbesSummary> {
  const { config, cwd, outputDirAbs, dryRun } = params;
  const fetchFn = params.fetchProbe ?? defaultFetchProbe;
  const shouldUpdateBaseline = params.updateBaseline ?? config.updateBaseline ?? false;
  const baselineAbsPath = config.baselinePath ? path.resolve(cwd, config.baselinePath) : undefined;
  const baselineRelPath = config.baselinePath ? config.baselinePath : undefined;
  const variables = params.variables ?? {};

  const activeProbes = config.probes.filter((probe) => {
    if (!params.phase || params.phase === "all") {
      return true;
    }
    const probePhase = probe.phase ?? "verify";
    return probePhase === params.phase || probePhase === "all";
  });

  let baselineByProbe: Record<string, Record<string, number | string | boolean | null>> = {};
  let sharedPerfMetricsBaseline: Record<string, number | string | boolean | null> | undefined;
  if (baselineAbsPath && existsSync(baselineAbsPath)) {
    try {
      const parsedBaseline = JSON.parse(readFileSync(baselineAbsPath, "utf-8")) as {
        probes?: Record<string, Record<string, number | string | boolean | null>>;
        ratchetMetrics?: Record<string, number | string | boolean | null>;
        metrics?: Record<string, number | string | boolean | null>;
      };
      if (parsedBaseline?.probes && typeof parsedBaseline.probes === "object") {
        baselineByProbe = parsedBaseline.probes;
      }
      if (parsedBaseline?.ratchetMetrics && typeof parsedBaseline.ratchetMetrics === "object") {
        sharedPerfMetricsBaseline = parsedBaseline.ratchetMetrics;
      } else if (parsedBaseline?.metrics && typeof parsedBaseline.metrics === "object") {
        sharedPerfMetricsBaseline = parsedBaseline.metrics;
      }
    } catch {
      // Malformed optional baseline falls back to direct assertions.
    }
  }

  if (dryRun) {
    return {
      enabled: true,
      status: "skipped_dry_run",
      total: activeProbes.length,
      passed: 0,
      failed: 0,
      ...(baselineRelPath ? { baselinePath: baselineRelPath } : {}),
      entries: activeProbes.map((probe) => ({
        name: probe.name,
        url: resolveProbeTemplate(probe.url, variables),
        ...(probe.phase ? { phase: probe.phase } : {}),
        status: "skipped_dry_run",
        durationMs: 0,
        metrics: {},
        failures: [],
      })),
    };
  }

  const probesDirAbs = path.join(outputDirAbs, "probes");
  mkdirSync(probesDirAbs, { recursive: true });

  const entries: VerifyProbeResultEntry[] = [];
  const nextBaselineProbes: Record<string, Record<string, number | string | boolean | null>> = {};

  for (const probe of activeProbes) {
    const startMs = Date.now();
    const resolvedUrl = resolveProbeTemplate(probe.url, variables);
    const requestOptions = buildProbeRequestOptions(probe, variables);
    const timeoutMs = probe.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const rawAbsPath = path.join(probesDirAbs, `${slugifyProbeName(probe.name)}.json`);
    const combinedForbidden = [
      ...(config.forbiddenFields ?? []),
      ...(probe.forbiddenFields ?? []),
    ];

    const runSingleFetch = async () => {
      const res = await fetchFn(resolvedUrl, timeoutMs, requestOptions);
      let parsedBody: unknown;
      let bodyValidJson = false;
      if (res.bodyText) {
        try {
          parsedBody = JSON.parse(res.bodyText);
          bodyValidJson = true;
        } catch {
          parsedBody = undefined;
        }
      }
      return { res, parsedBody, bodyValidJson };
    };

    const sampleCount = probe.samples ?? 1;
    if (sampleCount > 1) {
      const samplePayloads: unknown[] = [];
      let lastRes: { ok: boolean; status: number; bodyText: string; error?: string } = {
        ok: false,
        status: 0,
        bodyText: "",
      };
      let failureDuringSampling: string | undefined;

      for (let sampleIdx = 0; sampleIdx < sampleCount; sampleIdx += 1) {
        if (sampleIdx > 0) {
          await sleep(probe.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS);
        }
        const { res, parsedBody, bodyValidJson } = await runSingleFetch();
        lastRes = res;
        if (!res.ok) {
          failureDuringSampling = res.error
            ? `HTTP probe error (sample ${sampleIdx + 1}/${sampleCount}): ${res.error}`
            : `HTTP probe returned status ${res.status} (sample ${sampleIdx + 1}/${sampleCount})`;
          writeFileSync(rawAbsPath, res.bodyText || JSON.stringify({ error: failureDuringSampling }, null, 2), "utf-8");
          break;
        }
        if (!bodyValidJson) {
          failureDuringSampling = `Probe response body is not valid JSON (sample ${sampleIdx + 1}/${sampleCount}).`;
          writeFileSync(rawAbsPath, res.bodyText, "utf-8");
          break;
        }
        samplePayloads.push(parsedBody);
      }

      const durationMs = Date.now() - startMs;
      if (failureDuringSampling) {
        entries.push({
          name: probe.name,
          url: resolvedUrl,
          ...(probe.phase ? { phase: probe.phase } : {}),
          status: "failed",
          ...(lastRes.status > 0 ? { httpStatus: lastRes.status } : {}),
          durationMs,
          attempts: samplePayloads.length + 1,
          sampleCount: samplePayloads.length,
          rawJsonRelPath: toRelOrPosix(outputDirAbs, rawAbsPath),
          metrics: {},
          failures: [failureDuringSampling],
        });
        continue;
      }

      const aggregateMode = probe.aggregate ?? "median";
      writeFileSync(
        rawAbsPath,
        JSON.stringify({ samples: samplePayloads, last: samplePayloads[samplePayloads.length - 1] }, null, 2),
        "utf-8",
      );
      const evaluated = evaluateSampledProbeAssertions(
        samplePayloads,
        probe.assertions ?? [],
        aggregateMode,
        baselineByProbe[probe.name] ?? sharedPerfMetricsBaseline,
        combinedForbidden,
      );
      nextBaselineProbes[probe.name] = evaluated.metrics;
      entries.push({
        name: probe.name,
        url: resolvedUrl,
        ...(probe.phase ? { phase: probe.phase } : {}),
        status: evaluated.failures.length === 0 ? "passed" : "failed",
        httpStatus: lastRes.status,
        durationMs,
        attempts: sampleCount,
        sampleCount,
        aggregateMode,
        rawJsonRelPath: toRelOrPosix(outputDirAbs, rawAbsPath),
        metrics: evaluated.metrics,
        ...(evaluated.ratchetDetails ? { ratchetDetails: evaluated.ratchetDetails } : {}),
        failures: evaluated.failures,
      });
      continue;
    }

    const pollEnabled = probe.pollUntilMatch === true;
    const pollTimeoutMs = probe.pollTimeoutMs ?? timeoutMs;
    const pollIntervalMs = probe.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const deadlineMs = startMs + pollTimeoutMs;
    let attemptCount = 0;
    let lastAttempt!: Awaited<ReturnType<typeof runSingleFetch>>;
    let lastEvaluated: {
      metrics: Record<string, number | string | boolean | null>;
      failures: string[];
      ratchetDetails?: VerifyProbeRatchetDetail[];
    } = {
      metrics: {},
      failures: [],
    };

    while (true) {
      attemptCount += 1;
      lastAttempt = await runSingleFetch();
      if (lastAttempt.res.ok && lastAttempt.bodyValidJson) {
        lastEvaluated = evaluateProbeAssertions(
          lastAttempt.parsedBody,
          probe.assertions ?? [],
          baselineByProbe[probe.name] ?? sharedPerfMetricsBaseline,
          combinedForbidden,
        );
        if (lastEvaluated.failures.length === 0 || !pollEnabled) {
          break;
        }
      } else if (!pollEnabled) {
        break;
      }

      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) {
        break;
      }
      await sleep(Math.min(pollIntervalMs, remainingMs));
    }

    const durationMs = Date.now() - startMs;
    const { res, parsedBody, bodyValidJson } = lastAttempt;

    if (!res.ok) {
      const errorMsg = res.error
        ? `HTTP probe error: ${res.error}`
        : `HTTP probe returned status ${res.status}`;
      writeFileSync(rawAbsPath, res.bodyText || JSON.stringify({ error: errorMsg }, null, 2), "utf-8");
      entries.push({
        name: probe.name,
        url: resolvedUrl,
        ...(probe.phase ? { phase: probe.phase } : {}),
        status: "failed",
        ...(res.status > 0 ? { httpStatus: res.status } : {}),
        durationMs,
        ...(attemptCount > 1 ? { attempts: attemptCount } : {}),
        rawJsonRelPath: toRelOrPosix(outputDirAbs, rawAbsPath),
        metrics: {},
        failures: [errorMsg],
      });
      continue;
    }

    if (!bodyValidJson) {
      writeFileSync(rawAbsPath, res.bodyText, "utf-8");
      entries.push({
        name: probe.name,
        url: resolvedUrl,
        ...(probe.phase ? { phase: probe.phase } : {}),
        status: "failed",
        httpStatus: res.status,
        durationMs,
        ...(attemptCount > 1 ? { attempts: attemptCount } : {}),
        rawJsonRelPath: toRelOrPosix(outputDirAbs, rawAbsPath),
        metrics: {},
        failures: ["Probe response body is not valid JSON."],
      });
      continue;
    }

    writeFileSync(rawAbsPath, JSON.stringify(parsedBody, null, 2), "utf-8");
    nextBaselineProbes[probe.name] = lastEvaluated.metrics;

    entries.push({
      name: probe.name,
      url: resolvedUrl,
      ...(probe.phase ? { phase: probe.phase } : {}),
      status: lastEvaluated.failures.length === 0 ? "passed" : "failed",
      httpStatus: res.status,
      durationMs,
      ...(attemptCount > 1 ? { attempts: attemptCount } : {}),
      rawJsonRelPath: toRelOrPosix(outputDirAbs, rawAbsPath),
      metrics: lastEvaluated.metrics,
      ...(lastEvaluated.ratchetDetails ? { ratchetDetails: lastEvaluated.ratchetDetails } : {}),
      failures: lastEvaluated.failures,
    });
  }

  const passed = entries.filter((e) => e.status === "passed").length;
  const failed = entries.length - passed;
  let baselineUpdated = false;
  if (failed === 0 && shouldUpdateBaseline && baselineAbsPath) {
    mkdirSync(path.dirname(baselineAbsPath), { recursive: true });
    const tmpBaselinePath = `${baselineAbsPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(
      tmpBaselinePath,
      JSON.stringify(
        {
          schemaVersion: "e2e-probe-baseline/v1",
          updatedAt: new Date().toISOString(),
          ...(config.baselineMetadata ? { metadata: config.baselineMetadata } : {}),
          ...(config.forbiddenFields && config.forbiddenFields.length > 0
            ? { forbiddenFieldsExcluded: config.forbiddenFields }
            : {}),
          probes: nextBaselineProbes,
        },
        null,
        2,
      ),
      "utf-8",
    );
    renameSync(tmpBaselinePath, baselineAbsPath);
    baselineUpdated = true;
  }

  return {
    enabled: true,
    status: failed === 0 ? "passed" : "failed",
    total: entries.length,
    passed,
    failed,
    ...(baselineRelPath ? { baselinePath: baselineRelPath } : {}),
    ...(shouldUpdateBaseline ? { baselineUpdated } : {}),
    entries,
  };
}

/**
 * Evaluates current numeric telemetry metrics against a baseline map using
 * dual-bound relative tolerances (`max(base * factor, base + minAbsDelta)`).
 */
export function evaluatePerfRatchet(
  currentMetrics: Record<string, number | null | undefined> | null | undefined,
  baselineMetrics: Record<string, number | null | undefined> | null | undefined,
  tolerances: Record<string, PerfRatchetTolerance>,
): PerfRatchetResult {
  if (!currentMetrics || typeof currentMetrics !== "object") {
    return { enabled: false, baselineFound: false, passed: true, comparedCount: 0, regressions: [], details: {} };
  }
  if (!baselineMetrics || typeof baselineMetrics !== "object") {
    return { enabled: true, baselineFound: false, passed: true, comparedCount: 0, regressions: [], details: {} };
  }

  const regressions: PerfRatchetResult["regressions"] = [];
  const details: PerfRatchetResult["details"] = {};
  let comparedCount = 0;

  for (const [metricKey, tol] of Object.entries(tolerances)) {
    const current = currentMetrics[metricKey];
    const base = baselineMetrics[metricKey];
    if (typeof current !== "number" || !Number.isFinite(current) || typeof base !== "number" || !Number.isFinite(base)) {
      continue;
    }
    comparedCount += 1;
    const limit = Math.round(Math.max(base * tol.factor, base + tol.minAbsDelta) * 100) / 100;
    const regressed = current > limit;
    details[metricKey] = { base, current, limit, regressed };
    if (regressed) {
      regressions.push({
        metric: metricKey,
        base,
        current,
        limit,
        message: `${metricKey}=${current} exceeded relative ratchet limit ${limit} (baseline=${base})`,
      });
    }
  }

  return {
    enabled: true,
    baselineFound: true,
    comparedCount,
    passed: regressions.length === 0,
    regressions,
    details,
  };
}

/** Builds an absolute-path-free performance baseline document (`e2e-perf-baseline/v1`). */
export function buildPerfBaselineDocument(params: {
  metrics: Record<string, number | string | boolean | null>;
  target?: string;
  disclaimer?: string;
  forbiddenFieldsExcluded?: string[];
  metadata?: PerfBaselineMetadata;
  updatedAt?: string;
}): PerfBaselineDocument {
  return {
    schemaVersion: "e2e-perf-baseline/v1",
    updatedAt: params.updatedAt ?? new Date().toISOString(),
    ...(params.target ? { target: params.target } : {}),
    ...(params.disclaimer ? { disclaimer: params.disclaimer } : {}),
    trustedFieldsOnly: true,
    ...(params.forbiddenFieldsExcluded && params.forbiddenFieldsExcluded.length > 0
      ? { forbiddenFieldsExcluded: [...params.forbiddenFieldsExcluded] }
      : {}),
    ...(params.metadata ? { metadata: params.metadata } : {}),
    metrics: { ...params.metrics },
  };
}

/** Loads a saved `e2e-perf-baseline/v1` (or legacy `ratchetMetrics`) JSON document if present and valid. */
export function loadPerfBaseline(baselinePath: string): Record<string, unknown> | null {
  if (!baselinePath || !existsSync(baselinePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(baselinePath, "utf-8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Atomically writes a performance baseline JSON file using a same-directory temp file + `renameSync`. */
export function writePerfBaselineAtomic(baselinePath: string, doc: unknown): void {
  mkdirSync(path.dirname(baselinePath), { recursive: true });
  const tmpPath = `${baselinePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(doc, null, 2), "utf-8");
  renameSync(tmpPath, baselinePath);
}
