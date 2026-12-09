/** Capability contracts: tool capability profiles and describe_capabilities payloads.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile, CapabilitySupportLevel } from "./platform.js";
import type { OcrCapabilitySummary } from "./diagnostics.js";

export interface ToolCapability {
  toolName: string;
  supportLevel: CapabilitySupportLevel;
  note: string;
  requiresSession?: boolean;
  condition?: string;
  promotionGate?: SupportPromotionGate;
}

export interface CapabilityGroup {
  groupName: string;
  supportLevel: CapabilitySupportLevel;
  toolNames: string[];
  note?: string;
  condition?: string;
  promotionGate?: SupportPromotionGate;
}

export interface SupportPromotionGate {
  blocked: boolean;
  requiredProofLanes: Array<"simulator" | "real_device">;
  blockingReasons: string[];
}

export interface CapabilityProfile {
  platform: Platform;
  runnerProfile: RunnerProfile | null;
  toolCapabilities: ToolCapability[];
  groups: CapabilityGroup[];
  ocrFallback?: OcrCapabilitySummary;
}

export interface DescribeCapabilitiesInput {
  sessionId?: string;
  platform: Platform;
  runnerProfile?: RunnerProfile | null;
}

export interface DescribeCapabilitiesData {
  platform: Platform;
  runnerProfile: RunnerProfile | null;
  capabilities: CapabilityProfile;
}
