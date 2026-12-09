/** Recording contracts: record-session lifecycle, recorded steps, and screen recording.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile } from "./platform.js";
import type { ExecutionEvidence } from "./core.js";
import type { ActionIntent, ExportSessionFlowData, ExportSessionFlowInput, FlowGenerationReport } from "./flow.js";

export interface RecordTaskFlowInput extends ExportSessionFlowInput {
  goal?: string;
}

export interface RecordTaskFlowData extends ExportSessionFlowData {
  goal?: string;
}

export type RecordSessionStatus = "running" | "ended" | "cancelled";

export type RecordedEventType = "tap" | "type" | "swipe" | "back" | "home" | "app_switch";

export type RecordedStepConfidence = "high" | "medium" | "low";

export interface RawRecordedEvent {
  eventId: string;
  recordSessionId: string;
  timestamp: string;
  eventMonotonicMs?: number;
  eventType: RecordedEventType;
  x?: number;
  y?: number;
  normalizedPoint?: {
    x: number;
    y: number;
  };
  gesture?: {
    kind: "tap" | "swipe";
    start?: { x: number; y: number };
    end?: { x: number; y: number };
    durationMs?: number;
  };
  resolvedSelector?: {
    identifier?: string;
    resourceId?: string;
    text?: string;
    value?: string;
    contentDesc?: string;
    className?: string;
  };
  textDelta?: string;
  foregroundApp?: string;
  uiSnapshotRef?: string;
  rawLine?: string;
}

export interface RecordedStep {
  stepNumber: number;
  eventId: string;
  timestamp: string;
  actionType: ActionIntent["actionType"] | "tap";
  actionIntent?: ActionIntent;
  x?: number;
  y?: number;
  confidence: RecordedStepConfidence;
  reason: string;
  warnings?: string[];
}

export interface StartRecordSessionInput {
  sessionId: string;
  platform?: Platform;
  deviceId?: string;
  appId?: string;
  recordingProfile?: string;
  dryRun?: boolean;
}

export interface StartRecordSessionData {
  recordSessionId: string;
  sessionId: string;
  platform: Platform;
  deviceId: string;
  appId?: string;
  recordingProfile: string;
  status: RecordSessionStatus;
  startedAt: string;
  captureChannels: string[];
  rawEventsPath: string;
  pid?: number;
}

export interface GetRecordSessionStatusInput {
  recordSessionId: string;
}

export interface RecordSessionStatusData {
  recordSessionId: string;
  sessionId: string;
  platform: Platform;
  deviceId: string;
  appId?: string;
  status: RecordSessionStatus;
  startedAt: string;
  endedAt?: string;
  rawEventCount: number;
  recordedStepCount: number;
  rawEventsPath: string;
  flowPath?: string;
  warnings: string[];
}

export interface EndRecordSessionInput {
  recordSessionId: string;
  autoExport?: boolean;
  outputPath?: string;
  runReplayDryRun?: boolean;
  includeLaunchStep?: boolean;
  dryRun?: boolean;
}

export interface EndRecordSessionData {
  recordSessionId: string;
  status: RecordSessionStatus;
  endedAt: string;
  report: FlowGenerationReport;
}

export interface CancelRecordSessionInput {
  recordSessionId: string;
}

export interface CancelRecordSessionData {
  recordSessionId: string;
  cancelled: boolean;
  status: RecordSessionStatus;
  endedAt?: string;
}

export type RecordScreenMode = "fixed" | "start" | "stop";

export type RecordScreenBackend = "axe" | "simctl" | "adb" | "screencapture" | "none";

export interface RecordScreenInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  /** Target app bundle id for window-scoped macOS recording. */
  appId?: string;
  outputPath?: string;
  durationMs?: number;
  bitrateMbps?: number;
  dryRun?: boolean;
  mode?: RecordScreenMode;
  recordingId?: string;
  discardOnStop?: boolean;
  fps?: number;
  scale?: number;
}

export interface RecordScreenData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  durationMs: number;
  bitrateMbps?: number;
  commandLabels: string[];
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  evidence?: ExecutionEvidence[];
  mode?: RecordScreenMode;
  recordingId?: string;
  recordingActive?: boolean;
  discarded?: boolean;
  backend?: RecordScreenBackend;
  fps?: number;
  scale?: number;
  sizeBytes?: number;
}
