/**
 * Step-level watchdog probes for `verify`.
 *
 * The existing HTTP probes in `verify-probes.ts` run around the whole target
 * flow. Journeys and animated transitions need instrumentation at individual
 * step boundaries, so this module owns a small, pure step-phase contract and a
 * bounded executor. It deliberately has no dependency on `verify-probes.ts` so
 * both modules stay small and independently testable.
 */

export type VerifyProbePhase = "post" | "step";
export type VerifyStepProbeCheck = "ui-tree" | "logcat" | "syslog" | "perf" | "hang";
export type VerifyStepCheckStatus = "pass" | "fail" | "skip";

export interface VerifyStepProbeSpec {
  id?: string;
  stepIndex?: number;
  stepName?: string;
  stepAction?: string;
  checks: VerifyStepProbeCheck[];
  settleMs?: number;
  logPattern?: string;
  timeoutMs?: number;
  phase?: VerifyProbePhase;
}

export interface VerifyStepCheckResult {
  kind: string;
  status: VerifyStepCheckStatus;
  durationMs: number;
  detail?: string;
  artifactPath?: string;
  crashDetected?: boolean;
  hangDetected?: boolean;
}

export interface VerifyStepProbeResult {
  stepIndex: number;
  stepName?: string;
  phase: "step";
  status: VerifyStepCheckStatus;
  checks: VerifyStepCheckResult[];
  crashDetected?: boolean;
  hangDetected?: boolean;
}

export interface VerifyStepProbeContext {
  stepIndex: number;
  stepName?: string;
  stepAction?: string;
}

export interface VerifyStepWatchdogSummary {
  totalStepsProbed: number;
  failedSteps: number;
  crashCount: number;
  hangCount: number;
}

/** A capture result returned by an injected platform check callback. */
export interface VerifyStepCheckCapture {
  ok: boolean;
  status?: VerifyStepCheckStatus;
  detail?: string;
  artifactPath?: string;
  crash?: boolean;
  hang?: boolean;
}

export interface VerifyStepWatchdogDeps {
  settle?: (ms: number) => Promise<void>;
  inspectUiTree?: () => Promise<VerifyStepCheckCapture>;
  collectLogs?: (kind: "logcat" | "syslog", pattern?: string) => Promise<VerifyStepCheckCapture>;
  collectPerf?: () => Promise<VerifyStepCheckCapture>;
  detectHang?: () => Promise<VerifyStepCheckCapture>;
}

export interface RunStepWatchdogProbeInput {
  probe: VerifyStepProbeSpec;
  stepIndex: number;
  stepName?: string;
  stepAction?: string;
  dryRun?: boolean;
  hasDevice?: boolean;
  timeoutMs?: number;
  deps?: VerifyStepWatchdogDeps;
}

const DEFAULT_STEP_TIMEOUT_MS = 2500;

function defaultSettle(ms: number): Promise<void> {
  const bounded = Math.max(0, Math.min(ms, 5000));
  return bounded > 0 ? new Promise((resolve) => setTimeout(resolve, bounded)) : Promise.resolve();
}

function matchesName(target: string | undefined, pattern: string | undefined): boolean {
  if (!pattern || !target) return false;
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  if (trimmed.startsWith("regex:")) {
    try {
      return new RegExp(trimmed.slice("regex:".length)).test(target);
    } catch {
      return false;
    }
  }
  return target.includes(trimmed);
}

/**
 * Pure target matcher: a probe targets a step when it uses the `*` wildcard,
 * matches an exact `stepIndex`, or matches the step name/action (substring or
 * `regex:` prefixed expression). An empty target never matches.
 */
export function matchesStepProbeTarget(
  probe: VerifyStepProbeSpec,
  stepContext: VerifyStepProbeContext,
): boolean {
  if (probe.stepIndex !== undefined && Number.isFinite(probe.stepIndex)) {
    return probe.stepIndex === stepContext.stepIndex;
  }
  const nameHit = matchesName(stepContext.stepName, probe.stepName);
  const actionHit = matchesName(stepContext.stepAction, probe.stepAction);
  if (probe.stepName || probe.stepAction) {
    return nameHit || actionHit;
  }
  return false;
}

/** Aggregates step watchdog results into CI-friendly counters. */
export function aggregateStepWatchdogResults(
  results: readonly VerifyStepProbeResult[],
): VerifyStepWatchdogSummary {
  let failedSteps = 0;
  let crashCount = 0;
  let hangCount = 0;
  for (const result of results) {
    if (result.status === "fail") failedSteps += 1;
    if (result.crashDetected) crashCount += 1;
    if (result.hangDetected) hangCount += 1;
  }
  return {
    totalStepsProbed: results.length,
    failedSteps,
    crashCount,
    hangCount,
  };
}

async function runBoundedCheck(
  kind: VerifyStepProbeCheck,
  run: () => Promise<VerifyStepCheckCapture>,
  timeoutMs: number,
): Promise<VerifyStepCheckResult> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<VerifyStepCheckCapture>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, status: "skip", detail: `Timed out after ${timeoutMs}ms.` }),
      timeoutMs,
    );
  });
  try {
    const capture = await Promise.race([Promise.resolve().then(run), timeout]);
    const status: VerifyStepCheckStatus = capture.status ?? (capture.ok ? "pass" : "fail");
    return {
      kind,
      status,
      durationMs: Date.now() - started,
      ...(capture.detail ? { detail: capture.detail } : {}),
      ...(capture.artifactPath ? { artifactPath: capture.artifactPath } : {}),
      ...(capture.crash ? { crashDetected: true } : {}),
      ...(capture.hang ? { hangDetected: true } : {}),
    };
  } catch (error) {
    return {
      kind,
      status: "skip",
      durationMs: Date.now() - started,
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Bounded per-step executor. Missing callbacks, `dryRun`, and a missing device
 * all degrade to `skip` results instead of hanging or throwing.
 */
export async function runStepWatchdogProbe(
  input: RunStepWatchdogProbeInput,
): Promise<VerifyStepProbeResult> {
  const { probe, stepIndex, stepName, stepAction, dryRun, hasDevice, deps = {} } = input;
  const timeoutMs = Math.max(1, Math.floor(input.timeoutMs ?? probe.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS));
  const enabled = !dryRun && hasDevice !== false;

  if (enabled && probe.settleMs && probe.settleMs > 0) {
    await (deps.settle ?? defaultSettle)(probe.settleMs);
  }

  const checks: VerifyStepCheckResult[] = [];
  let crashDetected = false;
  let hangDetected = false;

  for (const kind of probe.checks) {
    let result: VerifyStepCheckResult;
    if (!enabled) {
      result = {
        kind,
        status: "skip",
        durationMs: 0,
        detail: dryRun ? "Skipped in dry-run." : "No active device attached.",
      };
    } else {
      const invoke = (): Promise<VerifyStepCheckCapture> => {
        switch (kind) {
          case "ui-tree":
            return deps.inspectUiTree ? deps.inspectUiTree() : Promise.resolve({ ok: false, status: "skip" as const, detail: "No ui-tree inspector available." });
          case "logcat":
            return deps.collectLogs ? deps.collectLogs("logcat", probe.logPattern) : Promise.resolve({ ok: false, status: "skip" as const, detail: "No logcat collector available." });
          case "syslog":
            return deps.collectLogs ? deps.collectLogs("syslog", probe.logPattern) : Promise.resolve({ ok: false, status: "skip" as const, detail: "No syslog collector available." });
          case "perf":
            return deps.collectPerf ? deps.collectPerf() : Promise.resolve({ ok: false, status: "skip" as const, detail: "No perf collector available." });
          case "hang":
            return deps.detectHang ? deps.detectHang() : Promise.resolve({ ok: false, status: "skip" as const, detail: "No hang detector available." });
        }
      };
      result = await runBoundedCheck(kind, invoke, timeoutMs);
      if (result.crashDetected) crashDetected = true;
      if (result.hangDetected || (kind === "hang" && result.status === "fail")) {
        hangDetected = true;
      }
    }
    checks.push(result);
  }

  const status: VerifyStepCheckStatus = checks.some((check) => check.status === "fail")
    ? "fail"
    : checks.every((check) => check.status === "skip")
      ? "skip"
      : "pass";

  return {
    stepIndex,
    ...(stepName ? { stepName } : {}),
    phase: "step",
    status,
    checks,
    ...(crashDetected ? { crashDetected } : {}),
    ...(hangDetected ? { hangDetected } : {}),
  };
}

/**
 * Runs every configured step probe against the step contexts it targets.
 * Deterministic order: specs in declaration order, steps in timeline order.
 */
export async function runConfiguredStepWatchdogs(input: {
  specs: readonly VerifyStepProbeSpec[];
  steps: readonly VerifyStepProbeContext[];
  dryRun?: boolean;
  hasDevice?: boolean;
  deps?: VerifyStepWatchdogDeps;
}): Promise<VerifyStepProbeResult[]> {
  const results: VerifyStepProbeResult[] = [];
  for (const spec of input.specs) {
    for (const step of input.steps) {
      if (!matchesStepProbeTarget(spec, step)) continue;
      results.push(
        await runStepWatchdogProbe({
          probe: spec,
          stepIndex: step.stepIndex,
          stepName: step.stepName,
          stepAction: step.stepAction,
          dryRun: input.dryRun,
          hasDevice: input.hasDevice,
          deps: input.deps,
        }),
      );
    }
  }
  return results;
}
