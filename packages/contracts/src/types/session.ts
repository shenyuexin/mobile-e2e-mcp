/** Session & device contracts: session lifecycle, device/doctor data, and app lifecycle payloads.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile } from "./platform.js";
import type { EvidenceCompleteness, ExecutionEvidence, ManualHandoffReason, StateSummary, TimelineEventLayer } from "./core.js";
import type { CrashAttribution, InterruptionEvent, LogSummary, ResumeCheckpoint } from "./diagnostics.js";
import type { CapabilityProfile } from "./capabilities.js";

export interface TimelineEvent {
  eventId?: string;
  timestamp: string;
  type: string;
  detail?: string;
  eventType?: string;
  actionId?: string;
  layer?: TimelineEventLayer;
  summary?: string;
  artifactRefs?: string[];
  stateSummary?: StateSummary;
  evidenceCompleteness?: EvidenceCompleteness;
}

export interface SessionTimelineEvent extends TimelineEvent {}

export interface Session { sessionId: string; platform: Platform; deviceId: string; appId: string; policyProfile: string; startedAt: string; artifactsRoot: string; timeline: SessionTimelineEvent[]; profile?: RunnerProfile | null; phase?: string | null; sampleName?: string | null; capabilities?: CapabilityProfile; latestStateSummary?: StateSummary; interruptionEvents?: InterruptionEvent[]; lastInterruptedActionCheckpoint?: ResumeCheckpoint; }

export interface DeviceDisplayScreen {
  id?: number;
  uuid?: string;
  role?: string;
  width: number;
  height: number;
  scale?: number;
  orientation?: string;
  rotation?: number;
  state?: string;
}

export interface DeviceHingeInfo {
  degrees?: number;
  mechanicalDegrees?: number;
  posture?: string;
}

export interface DeviceDisplayMetadata {
  activeScreen: DeviceDisplayScreen;
  otherScreens?: DeviceDisplayScreen[];
  hinge?: DeviceHingeInfo;
}

export interface DeviceInfo {
  id: string;
  name?: string;
  platform: Platform;
  state: string;
  available: boolean;
  capabilities?: CapabilityProfile;
  displays?: DeviceDisplayMetadata;
  busy?: boolean;
  lockReason?: string;
}

export interface DoctorCheck { name: string; status: "pass" | "warn" | "fail"; detail: string; }

export interface DoctorGuidanceItem { dependency: string; status: "pass" | "warn" | "fail"; platformScope: "android" | "ios" | "cross"; installCommands: string[]; verifyCommands: string[]; envHints: string[]; }

export interface DoctorData { checks: DoctorCheck[]; devices: { android: DeviceInfo[]; ios: DeviceInfo[]; macos?: DeviceInfo[] }; guidance: DoctorGuidanceItem[]; platform?: Platform; }

export interface DoctorInput { includeUnavailable?: boolean; platform?: Platform; }

export interface GetSessionStateInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  dryRun?: boolean;
}

export interface GetSessionStateData {
  dryRun: boolean;
  platform: Platform;
  runnerProfile: RunnerProfile;
  sessionRecordFound: boolean;
  state: StateSummary;
  latestKnownState?: StateSummary;
  latestKnownStateDelta?: string[];
  capabilities: CapabilityProfile;
  screenSummary: StateSummary;
  logSummary?: LogSummary;
  crashSummary?: LogSummary;
  /** Crash attribution from internal getCrashSignals call (Phase 11). Only present when crash signals detected. */
  crashAttribution?: CrashAttribution;
  evidence?: ExecutionEvidence[];
}

export interface RequestManualHandoffInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  reason: ManualHandoffReason;
  summary?: string;
  suggestedOperatorActions?: string[];
  resumeHints?: string[];
  blocking?: boolean;
  artifactRefs?: string[];
  stateSummary?: StateSummary;
  dryRun?: boolean;
}

export interface RequestManualHandoffData {
  requested: boolean;
  handoffId: string;
  reason: ManualHandoffReason;
  blocking: boolean;
  recordedAt: string;
  operatorPrompt: string;
  stateSummary?: StateSummary;
}

export interface InstallAppInput { sessionId: string; platform?: Platform; runnerProfile?: RunnerProfile; harnessConfigPath?: string; artifactPath?: string; deviceId?: string; dryRun?: boolean; }

export interface InstallAppData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  artifactPath?: string;
  installCommand: string[];
  exitCode: number | null;
}

export interface LaunchAppInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  launchUrl?: string;
  launchEnv?: Record<string, string>;
  launchArgs?: string[];
  terminateRunning?: boolean;
  /** Explicit .app bundle path for native macOS targets outside /Applications. */
  appBundlePath?: string;
  dryRun?: boolean;
}

export interface LaunchAppData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  appId: string;
  launchUrl?: string;
  launchEnvKeys?: string[];
  launchArgs?: string[];
  launchCommand: string[];
  exitCode: number | null;
}

export interface ListDevicesInput { includeUnavailable?: boolean; }

export type ResetAppStateStrategy = "clear_data" | "uninstall_reinstall" | "keychain_reset";

export interface ResetAppStateInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  artifactPath?: string;
  strategy?: ResetAppStateStrategy;
  /** Mandatory ephemeral sandbox root for macOS reset_app_state. */
  isolatedDataRoot?: string;
  dryRun?: boolean;
}

export interface ResetAppStateData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  strategy: ResetAppStateStrategy;
  appId?: string;
  artifactPath?: string;
  commandLabels: string[];
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
}

export interface TerminateAppInput { sessionId: string; platform?: Platform; runnerProfile?: RunnerProfile; harnessConfigPath?: string; deviceId?: string; appId?: string; dryRun?: boolean; }

export interface TerminateAppData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  appId: string;
  command: string[];
  exitCode: number | null;
  /** Native macOS processes terminated by this call (desktop only). */
  terminatedCount?: number;
}

export interface StartSessionInput { platform: Platform; sessionId?: string; deviceId?: string; appId?: string; policyProfile?: string; phase?: string | null; profile?: RunnerProfile | null; sampleName?: string | null; artifactsRoot?: string; harnessConfigPath?: string; }

export interface EndSessionInput { sessionId: string; artifacts?: string[]; }

export interface EndSessionData { closed: boolean; endedAt: string; }

export interface ListDevicesData { android: DeviceInfo[]; ios: DeviceInfo[]; macos: DeviceInfo[]; }
