import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { executeAxeCommandWithPool } from "./axe-serve-pool.js";
import { buildCrashAttribution } from "./crash-attribution.js";
import type {
  CollectDiagnosticsData,
  CollectDiagnosticsInput,
  DeviceInfo,
  DebugSignalSummary,
  DoctorCheck,
  GetCrashSignalsData,
  GetCrashSignalsInput,
  GetLogsData,
  GetLogsInput,
  Platform,
  LogSummary,
  ReasonCode,
  RecordScreenData,
  RecordScreenInput,
  ResetAppStateStrategy,
  RunnerProfile,
  ScreenshotData,
  ScreenshotInput,
  TerminateAppData,
  TerminateAppInput,
  ToolResult,
} from "@mobile-e2e-mcp/contracts";
import { assertNever, isSupportedPlatform, REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { buildCapabilityProfile } from "./capability-model.js";
import {
  buildMacosLogCommand,
  buildMacosRecordScreenCommand,
  buildMacosScreenshotDryRunCommand,
  buildMacosTerminateDryRunCommand,
  captureMacosWindowRecording,
  collectMacosDiagnosticReports,
  collectMacosLogs,
  captureMacosWindowScreenshot,
  MacosRecordPreflightError,
} from "./device-runtime-macos.js";
import { macosTerminate } from "./macos-ax-helper-runtime.js";
import { resolveMacosAppId } from "./ui-runtime-macos.js";
import {
  buildMacosUnsupportedCommandEnvelope,
  buildMacosUnsupportedCommandsEnvelope,
  buildMacosUnsupportedResult,
} from "./macos-phase0.js";
import {
  describeCapturePlatform,
  resolveRecordScreenBackend,
  shouldCaptureLogLines,
} from "./platform-value-model.js";
import { evidencePaths } from "./artifact-paths.js";
import {
  startBackgroundScreenRecording,
  stopBackgroundScreenRecording,
} from "./screen-recording-manager.js";
import { buildDefaultDeviceId, DEFAULT_FLOWS, DEFAULT_HARNESS_CONFIG_PATH, DEFAULT_RUNNER_PROFILE, isRecord, loadHarnessSelection, parseHarnessConfig, readNonEmptyString, readStringArray, resolveRepoPath } from "./harness-config.js";
import {
  type CollectDiagnosticsCapturePlan,
  type GetCrashSignalsCapturePlan,
  type GetLogsCapturePlan,
  resolveDeviceRuntimePlatformHooks,
} from "./device-runtime-platform.js";
import {
  buildExecutionEvidence,
  buildFailureReason,
  countNonEmptyLines,
  executeRunnerWithTestHooks as executeRunner,
  hasExecuteRunnerTestOverride,
  normalizePositiveInteger,
  toRelativePath,
} from "./runtime-shared.js";
import { classifyDebugSignal } from "./js-debug.js";
import { enrichIosSimulatorDisplayMetadata } from "./ios-simulator-env.js";
import { annotateIosSimulatorLocks } from "./ios-simulator-lock.js";
import { spawn } from "node:child_process";

export type GetLogsCapture = GetLogsCapturePlan;
export type GetCrashSignalsCapture = GetCrashSignalsCapturePlan;
export type CollectDiagnosticsCapture = CollectDiagnosticsCapturePlan;

// Diagnostics execution extracted to device-diagnostics-runtime.ts (hotspot split);
// re-exported here to preserve the public device-runtime surface.
export {
  buildCollectDiagnosticsCapture,
  buildGetCrashSignalsCapture,
  buildGetLogsCapture,
  collectDiagnosticsWithRuntime,
  getCrashSignalsWithRuntime,
  getLogsWithRuntime,
} from "./device-diagnostics-runtime.js";

export interface InstallArtifactSpec {
  kind: "file" | "directory";
  envVar: string;
  relativePath: string;
}

const DEFAULT_DEVICE_COMMAND_TIMEOUT_MS = 5000;
const DEFAULT_RECORD_SCREEN_DURATION_MS = 15_000;
const MAX_ANDROID_SCREENRECORD_DURATION_MS = 180_000;

function normalizeRecordDurationMs(value: number | undefined, platform: Platform): number {
  const normalized = normalizePositiveInteger(value, DEFAULT_RECORD_SCREEN_DURATION_MS);
  switch (platform) {
    case "android":
      return Math.min(MAX_ANDROID_SCREENRECORD_DURATION_MS, normalized);
    case "ios":
    case "macos":
      return normalized;
    default:
      return assertNever(platform, "normalizeRecordDurationMs");
  }
}

function normalizeRecordBitrateMbps(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Number(value.toFixed(2));
}

export function getInstallArtifactSpec(runnerProfile: RunnerProfile): InstallArtifactSpec | undefined {
  if (runnerProfile === "native_android") return { kind: "file", envVar: "NATIVE_ANDROID_APK_PATH", relativePath: "examples/demo-android-app/app/build/outputs/apk/debug/app-debug.apk" };
  if (runnerProfile === "native_ios") return { kind: "directory", envVar: "NATIVE_IOS_APP_PATH", relativePath: "examples/demo-ios-app/build/Build/Products/Debug-iphonesimulator/MobiTruKotlin.app" };
  if (runnerProfile === "flutter_android") return { kind: "file", envVar: "FLUTTER_APK_PATH", relativePath: "examples/demo-flutter-app/build/app/outputs/flutter-apk/app-debug.apk" };
  return undefined;
}

export function resolveInstallArtifactPath(repoRoot: string, runnerProfile: RunnerProfile, explicitArtifactPath?: string): string | undefined {
  if (explicitArtifactPath) {
    return path.isAbsolute(explicitArtifactPath) ? explicitArtifactPath : path.resolve(repoRoot, explicitArtifactPath);
  }
  const spec = getInstallArtifactSpec(runnerProfile);
  if (!spec) return undefined;
  const fromEnv = process.env[spec.envVar];
  return fromEnv ? fromEnv : path.resolve(repoRoot, spec.relativePath);
}

export function buildLaunchCommandWithRuntime(platform: Platform, params: {
  runnerProfile: RunnerProfile;
  deviceId: string;
  appId: string;
  launchUrl?: string;
  launchArgs?: string[];
  terminateRunning?: boolean;
  hasLaunchEnv?: boolean;
}): string[] {
  return resolveDeviceRuntimePlatformHooks(platform).buildLaunchCommand(params);
}

export function buildLaunchProcessEnvWithRuntime(platform: Platform, params: {
  deviceId: string;
  launchEnv?: Record<string, string>;
  baseEnv?: NodeJS.ProcessEnv;
}): {
  env: NodeJS.ProcessEnv;
  appliedKeys: string[];
  ignoredReason?: string;
} {
  const hook = resolveDeviceRuntimePlatformHooks(platform).buildLaunchProcessEnv;
  if (!hook) {
    return { env: { ...(params.baseEnv ?? process.env) }, appliedKeys: [] };
  }
  return hook(params);
}

export function buildInstallCommandWithRuntime(platform: Platform, params: {
  deviceId: string;
  artifactPath: string;
}): string[] {
  return resolveDeviceRuntimePlatformHooks(platform).buildInstallCommand(params);
}

export function buildResetPlanWithRuntime(platform: Platform, params: {
  strategy: ResetAppStateStrategy;
  deviceId: string;
  appId: string;
  artifactPath?: string;
}): {
  commandLabels: string[];
  commands: string[][];
  supportLevel: "full" | "partial";
  unsupportedReason?: string;
} {
  return resolveDeviceRuntimePlatformHooks(platform).buildResetPlan(params);
}

function parseAdbDevices(stdout: string, includeUnavailable: boolean): DeviceInfo[] {
  return stdout.replaceAll(String.fromCharCode(13), "").split(String.fromCharCode(10)).map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith("List of devices attached")).map((line) => {
    const [id, state = "unknown"] = line.split(/\s+/);
    return { id, platform: "android" as const, state, available: state === "device" };
  }).filter((device) => includeUnavailable || device.available);
}

function parseIosDevices(stdout: string, includeUnavailable: boolean): DeviceInfo[] {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed)) return [];
  const devicesSection = parsed.devices;
  if (!isRecord(devicesSection)) return [];
  const devicesByName = new Map<string, DeviceInfo>();
  for (const runtimeDevices of Object.values(devicesSection)) {
    if (!Array.isArray(runtimeDevices)) continue;
    for (const device of runtimeDevices) {
      if (!isRecord(device)) continue;
      const id = readNonEmptyString(device, "udid");
      const name = readNonEmptyString(device, "name");
      const state = readNonEmptyString(device, "state") ?? "unknown";
      const isAvailable = device.isAvailable === true;
      if (!id || !name) continue;
      const normalizedDevice: DeviceInfo = { id, name, platform: "ios", state, available: isAvailable && state.toLowerCase() !== "unavailable" };
      const existing = devicesByName.get(name);
      const existingScore = existing ? Number(existing.available) * 10 + Number(existing.state === "Booted") : -1;
      const nextScore = Number(normalizedDevice.available) * 10 + Number(normalizedDevice.state === "Booted");
      if (!existing || nextScore > existingScore) devicesByName.set(name, normalizedDevice);
    }
  }
  return Array.from(devicesByName.values()).filter((device) => includeUnavailable || device.available);
}

export function isIosPhysicalDeviceId(deviceId: string): boolean {
  return !/^[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}$/i.test(deviceId);
}

export function parseIosXctraceDevices(stdout: string, includeUnavailable: boolean): DeviceInfo[] {
  const devices: DeviceInfo[] = [];
  let currentSection: "devices" | "devices_offline" | "simulators" | undefined;
  const lines = stdout.replaceAll(String.fromCharCode(13), "").split(String.fromCharCode(10));
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    if (line === "== Devices ==") {
      currentSection = "devices";
      continue;
    }
    if (line === "== Devices Offline ==") {
      currentSection = "devices_offline";
      continue;
    }
    if (line === "== Simulators ==") {
      currentSection = "simulators";
      continue;
    }
    if (currentSection !== "devices" && currentSection !== "devices_offline") {
      continue;
    }
    const match = line.match(/^(.*?)\s*\(([^()]*)\)\s*\(([A-F0-9-]{10,})\)$/i);
    if (!match) {
      continue;
    }
    const [, rawName, , id] = match;
    const name = rawName.trim();
    const available = currentSection === "devices";
    const device: DeviceInfo = {
      id,
      name,
      platform: "ios",
      state: available ? "Connected" : "Offline",
      available,
    };
    if (includeUnavailable || device.available) {
      devices.push(device);
    }
  }
  return devices;
}

export function parseIosDevicectlDevices(stdout: string, includeUnavailable: boolean): DeviceInfo[] {
  const devices: DeviceInfo[] = [];
  const lines = stdout.replaceAll(String.fromCharCode(13), "").split(String.fromCharCode(10));
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Name") || line.startsWith("---") || line.startsWith("Failed to load")) {
      continue;
    }
    const match = line.match(/^(.*?)\s{2,}\S+\s{2,}([A-F0-9-]{10,})\s{2,}(available \(paired\)|available|unavailable)\s{2,}.*$/i);
    if (!match) {
      continue;
    }
    const [, rawName, id, rawState] = match;
    const available = rawState.toLowerCase().startsWith("available");
    const device: DeviceInfo = {
      id,
      name: rawName.trim(),
      platform: "ios",
      state: available ? "Connected" : "Offline",
      available,
    };
    if (includeUnavailable || device.available) {
      devices.push(device);
    }
  }
  return devices;
}

export function mergeIosPhysicalDevices(
  xctraceDevices: DeviceInfo[],
  devicectlDevices: DeviceInfo[],
  includeUnavailable: boolean,
): DeviceInfo[] {
  const mergedByName = new Map<string, DeviceInfo>();
  for (const device of xctraceDevices) {
    if (device.name) {
      mergedByName.set(device.name, device);
    }
  }
  for (const device of devicectlDevices) {
    const existing = device.name ? mergedByName.get(device.name) : undefined;
    if (existing) {
      mergedByName.set(device.name!, {
        ...existing,
        state: device.available ? device.state : existing.state,
        available: device.available || existing.available,
      });
      continue;
    }
    if (device.name) {
      mergedByName.set(device.name, device);
    }
  }
  return [...mergedByName.values()].filter((device) => includeUnavailable || device.available);
}

function mergeIosDiscoveredDevices(simulatorDevices: DeviceInfo[], physicalDevices: DeviceInfo[]): DeviceInfo[] {
  const merged = new Map<string, DeviceInfo>();
  for (const device of [...physicalDevices, ...simulatorDevices]) {
    const key = `${device.platform}:${device.id}`;
    merged.set(key, device);
  }
  return [...merged.values()];
}

export async function listAvailableDevices(repoRoot: string, includeUnavailable = false): Promise<{ android: DeviceInfo[]; ios: DeviceInfo[]; status: "success" | "partial"; reasonCode: ReasonCode; nextSuggestions: string[] }> {
  let androidDevices: DeviceInfo[] = [];
  let iosDevices: DeviceInfo[] = [];
  let status: "success" | "partial" = "success";
  let reasonCode: ReasonCode = REASON_CODES.ok;
  const nextSuggestions: string[] = [];
  try {
    const adbResult = await executeRunner(["adb", "devices"], repoRoot, process.env, { timeoutMs: DEFAULT_DEVICE_COMMAND_TIMEOUT_MS });
    androidDevices = adbResult.exitCode === 0 ? parseAdbDevices(adbResult.stdout, includeUnavailable).map((device) => ({ ...device, capabilities: buildCapabilityProfile("android", null) })) : [];
    if (adbResult.exitCode !== 0) {
      status = "partial"; reasonCode = REASON_CODES.deviceUnavailable; nextSuggestions.push("adb is unavailable or returned an error while listing Android devices.");
    }
  } catch {
    status = "partial"; reasonCode = REASON_CODES.deviceUnavailable; nextSuggestions.push("adb is unavailable in the current environment.");
  }
  try {
    const iosResult = await executeRunner(["xcrun", "simctl", "list", "devices", "available", "--json"], repoRoot, process.env, { timeoutMs: DEFAULT_DEVICE_COMMAND_TIMEOUT_MS });
    const simulatorDevices = iosResult.exitCode === 0 ? parseIosDevices(iosResult.stdout, includeUnavailable) : [];
    if (iosResult.exitCode !== 0) { status = "partial"; if (reasonCode === REASON_CODES.ok) reasonCode = REASON_CODES.deviceUnavailable; nextSuggestions.push("xcrun simctl returned an error while listing iOS simulators."); }
    let physicalDevices: DeviceInfo[] = [];
    try {
      const xctraceResult = await executeRunner(["xcrun", "xctrace", "list", "devices"], repoRoot, process.env, { timeoutMs: DEFAULT_DEVICE_COMMAND_TIMEOUT_MS });
      const xctraceDevices = xctraceResult.exitCode === 0 ? parseIosXctraceDevices(xctraceResult.stdout, true) : [];
      if (xctraceResult.exitCode !== 0) {
        status = "partial";
        if (reasonCode === REASON_CODES.ok) reasonCode = REASON_CODES.deviceUnavailable;
        nextSuggestions.push("xcrun xctrace returned an error while listing physical iOS devices.");
      }
      let devicectlDevices: DeviceInfo[] = [];
      try {
        const devicectlResult = await executeRunner(["xcrun", "devicectl", "list", "devices"], repoRoot, process.env, { timeoutMs: DEFAULT_DEVICE_COMMAND_TIMEOUT_MS });
        devicectlDevices = devicectlResult.exitCode === 0 ? parseIosDevicectlDevices(devicectlResult.stdout, true) : [];
        if (devicectlResult.exitCode !== 0) {
          status = "partial";
          if (reasonCode === REASON_CODES.ok) reasonCode = REASON_CODES.deviceUnavailable;
          nextSuggestions.push("xcrun devicectl returned an error while listing physical iOS devices.");
        }
      } catch {
        status = "partial";
        if (reasonCode === REASON_CODES.ok) reasonCode = REASON_CODES.deviceUnavailable;
        nextSuggestions.push("xcrun devicectl is unavailable in the current environment.");
      }
      physicalDevices = mergeIosPhysicalDevices(xctraceDevices, devicectlDevices, includeUnavailable);
    } catch {
      status = "partial";
      if (reasonCode === REASON_CODES.ok) reasonCode = REASON_CODES.deviceUnavailable;
      nextSuggestions.push("xcrun xctrace is unavailable in the current environment.");
    }
    const rawIosDevices = mergeIosDiscoveredDevices(simulatorDevices, physicalDevices).map((device) => ({
      ...device,
      capabilities: buildCapabilityProfile("ios", null),
    }));
    const displayEnrichedIosDevices = await enrichIosSimulatorDisplayMetadata(repoRoot, rawIosDevices);
    iosDevices = hasExecuteRunnerTestOverride()
      ? displayEnrichedIosDevices
      : await annotateIosSimulatorLocks(displayEnrichedIosDevices, { repoRoot });
  } catch {
    status = "partial"; if (reasonCode === REASON_CODES.ok) reasonCode = REASON_CODES.deviceUnavailable; nextSuggestions.push("xcrun simctl is unavailable in the current environment.");
  }
  if (androidDevices.length === 0 && iosDevices.length === 0 && status === "success") {
    status = "partial"; reasonCode = REASON_CODES.deviceUnavailable; nextSuggestions.push("No available Android devices or iOS simulators were detected.");
  }
  return { android: androidDevices, ios: iosDevices, status, reasonCode, nextSuggestions };
}

export function buildIosLogPredicateForApp(appId: string): string {
  const escaped = appId.replaceAll("'", "\\'");
  return `eventMessage CONTAINS[c] '${escaped}' OR processImagePath CONTAINS[c] '${escaped}' OR senderImagePath CONTAINS[c] '${escaped}'`;
}

export async function resolveAndroidAppPid(repoRoot: string, deviceId: string, appId: string): Promise<string | undefined> {
  const execution = await executeRunner(["adb", "-s", deviceId, "shell", "pidof", appId], repoRoot, process.env, { timeoutMs: DEFAULT_DEVICE_COMMAND_TIMEOUT_MS });
  if (execution.exitCode !== 0) return undefined;
  const candidate = execution.stdout.trim().split(/\s+/)[0];
  return candidate && /^\d+$/.test(candidate) ? candidate : undefined;
}

export function summarizeInfoCheck(name: string, status: DoctorCheck["status"], detail: string): DoctorCheck {
  return { name, status, detail };
}

function summarizeFileCheck(name: string, filePath: string): DoctorCheck {
  const exists = existsSync(filePath);
  return { name, status: exists ? "pass" : "fail", detail: exists ? `${filePath} exists.` : `${filePath} is missing.` };
}

async function checkTcpReachability(label: string, host: string, port: number): Promise<DoctorCheck> {
  const net = await import("node:net");
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const timeoutMs = 1500;
    const finish = (status: DoctorCheck["status"], detail: string) => { socket.destroy(); resolve(summarizeInfoCheck(label, status, detail)); };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish("pass", `${host}:${String(port)} is reachable.`));
    socket.once("timeout", () => finish("warn", `${host}:${String(port)} did not respond within ${String(timeoutMs)}ms.`));
    socket.once("error", (error) => finish("warn", error.message));
  });
}

async function checkAdbReverseMappings(label: string, deviceId: string, mappings: string[], repoRoot: string): Promise<DoctorCheck> {
  if (mappings.length === 0) return summarizeInfoCheck(label, "pass", "No adb reverse mappings configured.");
  try {
    const result = await executeRunner(["adb", "-s", deviceId, "reverse", "--list"], repoRoot, process.env);
    if (result.exitCode !== 0) return summarizeInfoCheck(label, "warn", "adb reverse mappings could not be inspected.");
    const lines = result.stdout.replaceAll(String.fromCharCode(13), "").split(String.fromCharCode(10)).filter(Boolean);
    const missing = mappings.filter((mapping) => { const parts = mapping.split(/\s+/).filter(Boolean); return !lines.some((line) => parts.every((part) => line.includes(part))); });
    return missing.length === 0 ? summarizeInfoCheck(label, "pass", `Configured adb reverse mappings are active for ${deviceId}.`) : summarizeInfoCheck(label, "warn", `Missing adb reverse mapping(s) for ${deviceId}: ${missing.join(", ")}`);
  } catch {
    return summarizeInfoCheck(label, "warn", "adb reverse mappings could not be inspected.");
  }
}

export async function collectHarnessChecks(repoRoot: string): Promise<DoctorCheck[]> {
  const harnessConfigPath = path.resolve(repoRoot, DEFAULT_HARNESS_CONFIG_PATH);
  const checks: DoctorCheck[] = [summarizeFileCheck("sample harness config", harnessConfigPath)];
  if (!existsSync(harnessConfigPath)) return checks;
  const parsedConfig = await parseHarnessConfig(repoRoot, DEFAULT_HARNESS_CONFIG_PATH);
  const sample = parsedConfig.sample;
  if (isRecord(sample)) {
    const goldenFlow = readNonEmptyString(sample, "golden_flow");
    if (goldenFlow) checks.push(summarizeInfoCheck("sample golden flow", "pass", `Configured golden flow: ${goldenFlow}`));
  }
  const platforms = parsedConfig.platforms;
  if (isRecord(platforms)) {
    for (const [platform, config] of Object.entries(platforms)) {
      if (!isRecord(config)) continue;
      if (!isSupportedPlatform(platform) || platform === "macos") continue;
      const runnerScript = readNonEmptyString(config, "runner_script");
      const interruptionPolicy = readNonEmptyString(config, "interruption_policy");
      const launchUrl = readNonEmptyString(config, "launch_url");
      const deviceId = readNonEmptyString(config, "device_udid") ?? buildDefaultDeviceId(platform);
      const adbReverseMappings = readStringArray(config, "adb_reverse");
      if (runnerScript) checks.push(summarizeFileCheck(`${platform} phase1 runner`, path.resolve(repoRoot, runnerScript)));
      if (interruptionPolicy) checks.push(summarizeFileCheck(`${platform} interruption policy`, path.resolve(repoRoot, interruptionPolicy)));
      const phase1Flow = path.resolve(repoRoot, DEFAULT_FLOWS[platform as Platform]);
      checks.push(summarizeFileCheck(`${platform} phase1 flow`, phase1Flow));
      if (launchUrl) {
        try { const url = new URL(launchUrl); if (url.hostname && url.port) checks.push(await checkTcpReachability(`${platform} launch URL`, url.hostname, Number(url.port))); }
        catch { checks.push(summarizeInfoCheck(`${platform} launch URL`, "warn", `${launchUrl} could not be parsed for reachability checks.`)); }
      }
      if (platform === "android") checks.push(await checkAdbReverseMappings("android adb reverse", deviceId, adbReverseMappings, repoRoot));
    }
  }
  const phase3Validations = parsedConfig.phase3_validations;
  if (isRecord(phase3Validations)) {
    for (const [profile, config] of Object.entries(phase3Validations)) {
      if (!isRecord(config)) continue;
      const runnerScript = readNonEmptyString(config, "runner_script");
      const flows = readStringArray(config, "flows");
      if (runnerScript) checks.push(summarizeFileCheck(`${profile} runner`, path.resolve(repoRoot, runnerScript)));
      for (const flow of flows) checks.push(summarizeFileCheck(`${profile} flow`, path.resolve(repoRoot, flow)));
    }
  }
  return checks;
}

export async function terminateAppWithRuntime(input: TerminateAppInput): Promise<ToolResult<TerminateAppData>> {
  const startTime = Date.now();
  if (input.platform === "macos") {
    const appId = input.appId;
    if (!appId) {
      return {
        status: "failed",
        reasonCode: REASON_CODES.configurationError,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: { dryRun: Boolean(input.dryRun), runnerProfile: "native_macos", appId: "", command: [], exitCode: null },
        nextSuggestions: ["Pass appId (bundle id) for native macOS termination."],
      };
    }
    const repoRoot = resolveRepoPath();
    if (input.dryRun) {
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: {
          dryRun: true,
          runnerProfile: "native_macos",
          appId,
          command: buildMacosTerminateDryRunCommand(appId),
          exitCode: 0,
        },
        nextSuggestions: ["Run terminate_app without dryRun to stop the target macOS application."],
      };
    }
    try {
      const termination = await macosTerminate(repoRoot, appId);
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: {
          dryRun: false,
          runnerProfile: "native_macos",
          appId,
          command: termination.command,
          exitCode: termination.exitCode,
          terminatedCount: termination.data.terminatedCount,
        },
        nextSuggestions: termination.data.terminatedCount > 0
          ? []
          : ["No running process matched the bundle id at termination time."],
      };
    } catch (error) {
      return {
        status: "failed",
        reasonCode: REASON_CODES.deviceUnavailable,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: {
          dryRun: false,
          runnerProfile: "native_macos",
          appId,
          command: buildMacosTerminateDryRunCommand(appId),
          exitCode: null,
        },
        nextSuggestions: [error instanceof Error ? error.message : String(error)],
      };
    }
  }
  if (!input.platform) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: { dryRun: Boolean(input.dryRun), runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE, appId: input.appId ?? "", command: [], exitCode: null },
      nextSuggestions: ["Provide platform explicitly, or call terminate_app with an active sessionId so MCP can resolve platform from session context."],
    };
  }
  const repoRoot = resolveRepoPath();
  const platform = input.platform;
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
  const selection = await loadHarnessSelection(repoRoot, platform, runnerProfile, input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH);
  const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(platform);
  const appId = input.appId ?? selection.appId;
  const command = resolveDeviceRuntimePlatformHooks(platform).buildTerminateCommand(deviceId, appId);

  if (input.dryRun) {
    return { status: "success", reasonCode: REASON_CODES.ok, sessionId: input.sessionId, durationMs: Date.now() - startTime, attempts: 1, artifacts: [], data: { dryRun: true, runnerProfile, appId, command, exitCode: 0 }, nextSuggestions: ["Run terminate_app without dryRun to stop the target app."] };
  }

  const execution = await executeRunner(command, repoRoot, process.env);
  return {
    status: execution.exitCode === 0 ? "success" : "failed",
    reasonCode: execution.exitCode === 0 ? REASON_CODES.ok : buildFailureReason(execution.stderr, execution.exitCode),
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data: { dryRun: false, runnerProfile, appId, command, exitCode: execution.exitCode },
    nextSuggestions: execution.exitCode === 0 ? [] : ["Check device state and appId before retrying terminate_app."],
  };
}

export async function takeScreenshotWithRuntime(input: ScreenshotInput): Promise<ToolResult<ScreenshotData>> {
  const startTime = Date.now();
  if (input.platform === "macos") {
    const repoRoot = resolveRepoPath();
    const runnerProfile = input.runnerProfile ?? "native_macos";
    const appId = await resolveMacosAppId(repoRoot, input.sessionId, input.appId);
    const relativeOutputPath = input.outputPath
      ?? path.posix.join(evidencePaths.screenshots(), input.sessionId, `macos-${runnerProfile}.png`);
    const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);
    const emptyData: ScreenshotData = {
      dryRun: Boolean(input.dryRun),
      runnerProfile,
      outputPath: relativeOutputPath,
      command: [],
      exitCode: null,
    };
    if (!appId) {
      return {
        status: "failed",
        reasonCode: REASON_CODES.configurationError,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: emptyData,
        nextSuggestions: [
          "Pass an explicit appId (bundle id) to capture a window-scoped macOS screenshot; whole-desktop capture is intentionally disabled.",
        ],
      };
    }
    if (input.dryRun) {
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: {
          ...emptyData,
          dryRun: true,
          exitCode: 0,
          command: buildMacosScreenshotDryRunCommand(),
          evidence: [buildExecutionEvidence("screenshot", relativeOutputPath, "partial", "Planned window-scoped macOS screenshot.")],
        },
        nextSuggestions: ["Run without dryRun to capture the target application window (screencapture -x -o -l <CGWindowID>)."],
      };
    }
    try {
      const capture = await captureMacosWindowScreenshot(repoRoot, {
        appId,
        absoluteOutputPath,
      });
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [toRelativePath(repoRoot, absoluteOutputPath)],
        data: {
          ...emptyData,
          dryRun: false,
          command: capture.command,
          exitCode: capture.exitCode,
          evidence: [buildExecutionEvidence("screenshot", relativeOutputPath, "partial", `Captured macOS window ${String(capture.windowId)} with screencapture -x -o -l.`)],
        },
        nextSuggestions: [],
      };
    } catch (error) {
      const helperError = error as { errorCode?: string; message?: string };
      const noWindow = helperError.errorCode === "NO_VISIBLE_WINDOW" || helperError.errorCode === "APPLICATION_NOT_RUNNING";
      return {
        status: "failed",
        reasonCode: noWindow ? REASON_CODES.noMatch : REASON_CODES.deviceUnavailable,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: emptyData,
        nextSuggestions: [helperError.message ?? "Window-scoped macOS screenshot failed."],
      };
    }
  }
  if (!input.platform) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
        outputPath: input.outputPath ?? path.posix.join(evidencePaths.screenshots(), input.sessionId, "unknown.png"),
        command: [],
        exitCode: null,
      },
      nextSuggestions: ["Provide platform explicitly, or call take_screenshot with an active sessionId so MCP can resolve platform from session context."],
    };
  }

  const repoRoot = resolveRepoPath();
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
  const hooks = resolveDeviceRuntimePlatformHooks(input.platform);
  const selection = await loadHarnessSelection(repoRoot, input.platform, runnerProfile, input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH);
  const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(input.platform);
  const relativeOutputPath = input.outputPath ?? path.posix.join(evidencePaths.screenshots(), input.sessionId, `${input.platform}-${runnerProfile}.png`);
  const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);
  const command = hooks.buildScreenshotCommand(deviceId, absoluteOutputPath);

  await mkdir(path.dirname(absoluteOutputPath), { recursive: true });

  if (input.dryRun) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: { dryRun: true, runnerProfile, outputPath: relativeOutputPath, command, exitCode: 0, evidence: [buildExecutionEvidence("screenshot", relativeOutputPath, hooks.screenshotSupportLevel, "Planned screenshot artifact path.")] },
      nextSuggestions: [hooks.screenshotDryRunSuggestion],
    };
  }

  if (hooks.screenshotUsesStdoutCapture) {
    const execution = await new Promise<{ exitCode: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(command[0], command.slice(1), { cwd: repoRoot, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      const stdoutChunks: Buffer[] = [];
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on("data", (chunk: Buffer | string) => { stderr += chunk.toString(); });
      child.on("error", reject);
      child.on("close", async (exitCode) => {
        await writeFile(absoluteOutputPath, Buffer.concat(stdoutChunks));
        resolve({ exitCode, stderr });
      });
    });
    return {
      status: execution.exitCode === 0 ? "success" : "failed",
      reasonCode: execution.exitCode === 0 ? REASON_CODES.ok : buildFailureReason(execution.stderr, execution.exitCode),
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [toRelativePath(repoRoot, absoluteOutputPath)],
      data: { dryRun: false, runnerProfile, outputPath: relativeOutputPath, command, exitCode: execution.exitCode, evidence: [buildExecutionEvidence("screenshot", relativeOutputPath, hooks.screenshotSupportLevel, "Captured Android screenshot artifact.")] },
      nextSuggestions: execution.exitCode === 0 ? [] : [hooks.screenshotFailureSuggestion],
    };
  }

  const execution = await executeRunner(command, repoRoot, process.env);
  if (execution.exitCode === 0) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [toRelativePath(repoRoot, absoluteOutputPath)],
      data: { dryRun: false, runnerProfile, outputPath: relativeOutputPath, command, exitCode: 0, evidence: [buildExecutionEvidence("screenshot", relativeOutputPath, hooks.screenshotSupportLevel, "Captured iOS screenshot artifact.")] },
      nextSuggestions: [],
    };
  }

  const fallbackCommand = hooks.buildScreenshotFallbackCommand?.(deviceId, absoluteOutputPath);
  if (fallbackCommand) {
    const fallbackExecution =
      fallbackCommand[0] === "axe"
        ? await executeAxeCommandWithPool(fallbackCommand, repoRoot, process.env)
        : await executeRunner(fallbackCommand, repoRoot, process.env);
    if (fallbackExecution.exitCode === 0) {
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 2,
        artifacts: [toRelativePath(repoRoot, absoluteOutputPath)],
        data: {
          dryRun: false,
          runnerProfile,
          outputPath: relativeOutputPath,
          command: fallbackCommand,
          exitCode: 0,
          evidence: [
            buildExecutionEvidence(
              "screenshot",
              relativeOutputPath,
              hooks.screenshotSupportLevel,
              "Captured iOS screenshot artifact via axe fallback after simctl screenshot failure.",
            ),
          ],
        },
        nextSuggestions: [],
      };
    }
    const combinedStderr = [execution.stderr, fallbackExecution.stderr].filter(Boolean).join("\n");
    return {
      status: "failed",
      reasonCode: buildFailureReason(combinedStderr, fallbackExecution.exitCode ?? execution.exitCode),
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 2,
      artifacts: [],
      data: { dryRun: false, runnerProfile, outputPath: relativeOutputPath, command: fallbackCommand, exitCode: fallbackExecution.exitCode },
      nextSuggestions: [hooks.screenshotFailureSuggestion],
    };
  }

  return {
    status: "failed",
    reasonCode: buildFailureReason(execution.stderr, execution.exitCode),
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data: { dryRun: false, runnerProfile, outputPath: relativeOutputPath, command, exitCode: execution.exitCode },
    nextSuggestions: [hooks.screenshotFailureSuggestion],
  };
}

/** Exhaustive runner-profile selection for recording; only macOS uses a native profile. */
function resolveRecordRunnerProfile(platform: Platform | undefined): RunnerProfile {
  switch (platform) {
    case "macos":
      return "native_macos";
    case "android":
    case "ios":
    case undefined:
      return DEFAULT_RUNNER_PROFILE;
    default:
      return assertNever(platform, "resolveRecordRunnerProfile");
  }
}

async function runMacosFixedScreenRecording(
  input: RecordScreenInput,
  runnerProfile: RunnerProfile,
  relativeOutputPath: string,
  absoluteOutputPath: string,
  startTime: number,
): Promise<ToolResult<RecordScreenData>> {
  const repoRoot = resolveRepoPath();
  const durationMs = normalizeRecordDurationMs(input.durationMs, "macos");
  const durationSeconds = Math.max(1, Math.min(180, Math.round(durationMs / 1000)));
  const emptyData: RecordScreenData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile,
    outputPath: relativeOutputPath,
    durationMs,
    commandLabels: [],
    commands: [],
    exitCode: null,
    supportLevel: "partial",
    mode: "fixed",
    backend: "screencapture",
  };
  if (input.dryRun) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        ...emptyData,
        commandLabels: ["record_macos_window"],
        commands: [buildMacosRecordScreenCommand(null, durationSeconds, absoluteOutputPath)],
        exitCode: 0,
      },
      nextSuggestions: ["Run without dryRun to record the target application window with screencapture -v -x -R."],
    };
  }
  try {
    const capture = await captureMacosWindowRecording(repoRoot, {
      sessionId: input.sessionId,
      explicitAppId: input.appId,
      durationMs,
      absoluteOutputPath,
    });
    return {
      status: capture.exitCode === 0 ? "success" : "partial",
      reasonCode: capture.exitCode === 0 ? REASON_CODES.ok : REASON_CODES.adapterError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: capture.exitCode === 0 ? [relativeOutputPath] : [],
      data: {
        ...emptyData,
        commandLabels: ["record_macos_window"],
        commands: [capture.command],
        exitCode: capture.exitCode,
        backend: resolveRecordScreenBackend("macos"),
      },
      nextSuggestions: capture.exitCode === 0 ? [] : [capture.stderr.trim() || "screencapture -v did not complete successfully."],
    };
  } catch (error) {
    const preflight = error instanceof MacosRecordPreflightError ? error : undefined;
    const reasonCode = preflight?.reasonCode === "noMatch"
      ? REASON_CODES.noMatch
      : preflight
        ? REASON_CODES.configurationError
        : REASON_CODES.deviceUnavailable;
    return {
      status: "failed",
      reasonCode,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: emptyData,
      nextSuggestions: [error instanceof Error ? error.message : String(error)],
    };
  }
}

export async function recordScreenWithRuntime(input: RecordScreenInput): Promise<ToolResult<RecordScreenData>> {
  const startTime = Date.now();
  const mode = input.mode ?? "fixed";
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;

  if (mode !== "fixed" && mode !== "start" && mode !== "stop") {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile,
        outputPath: input.outputPath ?? "",
        durationMs: 0,
        commandLabels: [],
        commands: [],
        exitCode: null,
        supportLevel: "partial",
      },
      nextSuggestions: [`Invalid record_screen mode '${String(mode)}'. Expected 'fixed', 'start', or 'stop'.`],
    };
  }

  if (mode === "stop") {
    return stopBackgroundScreenRecording({
      input,
      runnerProfile,
      platform: input.platform,
      deviceId: input.deviceId,
      startTime,
    });
  }

  if (!input.platform) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile,
        outputPath: input.outputPath ?? path.posix.join(evidencePaths.recordVideos(), input.sessionId, "unknown.mp4"),
        durationMs: normalizeRecordDurationMs(input.durationMs, "android"),
        bitrateMbps: normalizeRecordBitrateMbps(input.bitrateMbps),
        commandLabels: [],
        commands: [],
        exitCode: null,
        supportLevel: "partial",
        mode,
      },
      nextSuggestions: ["Provide platform explicitly, or call record_screen with an active sessionId so MCP can resolve platform from session context."],
    };
  }

  const repoRoot = resolveRepoPath();
  if (input.platform === "macos") {
    const recordProfile = resolveRecordRunnerProfile(input.platform);
    const relativeOutputPath = input.outputPath
      ?? path.posix.join(evidencePaths.recordVideos(), input.sessionId, `macos-${recordProfile}.mov`);
    const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);
    if (mode === "start") {
      return startBackgroundScreenRecording({
        input,
        repoRoot,
        platform: input.platform,
        runnerProfile: recordProfile,
        deviceId: input.deviceId ?? "macos-local",
        relativeOutputPath,
        absoluteOutputPath,
        startTime,
      });
    }
    return runMacosFixedScreenRecording(input, recordProfile, relativeOutputPath, absoluteOutputPath, startTime);
  }

  const hooks = resolveDeviceRuntimePlatformHooks(input.platform);
  const selection = await loadHarnessSelection(repoRoot, input.platform, runnerProfile, input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH);
  const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(input.platform);
  const bitrateMbps = normalizeRecordBitrateMbps(input.bitrateMbps);
  const relativeOutputPath = input.outputPath ?? path.posix.join(evidencePaths.recordVideos(), input.sessionId, `${input.platform}-${runnerProfile}.mp4`);
  const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);

  if (mode === "start") {
    return startBackgroundScreenRecording({
      input,
      repoRoot,
      platform: input.platform,
      runnerProfile,
      deviceId,
      relativeOutputPath,
      absoluteOutputPath,
      bitrateMbps,
      startTime,
    });
  }

  const durationMs = normalizeRecordDurationMs(input.durationMs, input.platform);

  if (input.platform === "ios" && isIosPhysicalDeviceId(deviceId) && !input.dryRun) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.unsupportedOperation,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: false,
        runnerProfile,
        outputPath: relativeOutputPath,
        durationMs,
        bitrateMbps,
        commandLabels: ["record_unsupported_physical_ios"],
        commands: [],
        exitCode: null,
        supportLevel: "partial",
        mode: "fixed",
      },
      nextSuggestions: [
        "iOS physical-device screen recording is not supported in this adapter path. Use an iOS simulator for automated MP4 capture.",
      ],
    };
  }

  await mkdir(path.dirname(absoluteOutputPath), { recursive: true });

  const plan = hooks.buildRecordScreenPlan({
    sessionId: input.sessionId,
    deviceId,
    durationMs,
    bitrateMbps,
    absoluteOutputPath,
  });

  if (input.dryRun) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: true,
        runnerProfile,
        outputPath: relativeOutputPath,
        durationMs,
        bitrateMbps,
        commandLabels: plan.commandLabels,
        commands: plan.commands,
        exitCode: 0,
        supportLevel: plan.supportLevel,
        mode: "fixed",
        backend: resolveRecordScreenBackend(input.platform),
        evidence: [buildExecutionEvidence("screen_recording", relativeOutputPath, plan.supportLevel, `Planned ${describeCapturePlatform(input.platform)} screen recording artifact path.`)],
      },
      nextSuggestions: [plan.dryRunSuggestion],
    };
  }

  const [recordCommand, pullCommand, cleanupCommand] = plan.commands;
  const fallbackCommand = plan.fallbackCommands?.[0];
  let recordExecution = await executeRunner(recordCommand, repoRoot, process.env);
  let effectiveCommands = [...plan.commands];
  let effectiveLabels = [...plan.commandLabels];
  let attempts = 1;
  let usedFallback = false;

  if (recordExecution.exitCode !== 0 && fallbackCommand) {
    attempts = 2;
    const fallbackExecution = await executeRunner(fallbackCommand, repoRoot, process.env);
    effectiveCommands = [...effectiveCommands, fallbackCommand];
    effectiveLabels = [...effectiveLabels, ...(plan.fallbackCommandLabels ?? ["record_fallback"])];
    recordExecution = fallbackExecution;
    usedFallback = fallbackExecution.exitCode === 0;
  }

  const backend = resolveRecordScreenBackend(input.platform, usedFallback);

  if (recordExecution.exitCode !== 0) {
    if (cleanupCommand) {
      await executeRunner(cleanupCommand, repoRoot, process.env).catch(() => undefined);
    }
    return {
      status: "failed",
      reasonCode: buildFailureReason(recordExecution.stderr, recordExecution.exitCode),
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts,
      artifacts: [],
      data: {
        dryRun: false,
        runnerProfile,
        outputPath: relativeOutputPath,
        durationMs,
        bitrateMbps,
        commandLabels: effectiveLabels,
        commands: effectiveCommands,
        exitCode: recordExecution.exitCode,
        supportLevel: plan.supportLevel,
        mode: "fixed",
        backend,
      },
      nextSuggestions: [plan.failureSuggestion],
    };
  }

  const finalizeExecution = pullCommand ? await executeRunner(pullCommand, repoRoot, process.env) : recordExecution;
  if (cleanupCommand) {
    await executeRunner(cleanupCommand, repoRoot, process.env).catch(() => undefined);
  }
  const fileStat = finalizeExecution.exitCode === 0 ? await stat(absoluteOutputPath).catch(() => null) : null;
  const sizeBytes = fileStat?.size;

  return {
    status: finalizeExecution.exitCode === 0 ? "success" : "failed",
    reasonCode: finalizeExecution.exitCode === 0 ? REASON_CODES.ok : buildFailureReason(finalizeExecution.stderr, finalizeExecution.exitCode),
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts,
    artifacts: finalizeExecution.exitCode === 0 ? [relativeOutputPath] : [],
    data: {
      dryRun: false,
      runnerProfile,
      outputPath: relativeOutputPath,
      durationMs,
      bitrateMbps,
      commandLabels: effectiveLabels,
      commands: effectiveCommands,
      exitCode: finalizeExecution.exitCode,
      supportLevel: plan.supportLevel,
      mode: "fixed",
      backend,
      ...(typeof sizeBytes === "number" ? { sizeBytes } : {}),
      evidence: finalizeExecution.exitCode === 0
        ? [buildExecutionEvidence("screen_recording", relativeOutputPath, plan.supportLevel, `Captured ${describeCapturePlatform(input.platform)} screen recording artifact${usedFallback ? " (AXe fallback)" : ""}.`)]
        : undefined,
    },
    nextSuggestions: finalizeExecution.exitCode === 0 ? [] : [input.platform === "android"
      ? "Android recording completed but artifact pull failed. Check adb device connectivity and storage path."
      : plan.failureSuggestion],
  };
}

