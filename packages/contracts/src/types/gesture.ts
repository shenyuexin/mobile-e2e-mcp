/** Gesture & desktop-input contracts: tap/press-key payloads and perform_gesture specifications.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile } from "./platform.js";
import type { ScrollOnlyContainerBounds, UiPoint } from "./core.js";

export type DesktopMouseButton = "left" | "right" | "middle";

export type DesktopKeyModifier = "cmd" | "shift" | "alt" | "ctrl";

export interface TapInput { sessionId: string; platform?: Platform; runnerProfile?: RunnerProfile; harnessConfigPath?: string; deviceId?: string; appId?: string; x: number; y: number; button?: DesktopMouseButton; clickCount?: number; modifiers?: DesktopKeyModifier[]; dryRun?: boolean; }

export interface TapData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  x: number;
  y: number;
  command: string[];
  exitCode: number | null;
}

export interface PressKeyInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  key?: string;
  modifiers?: DesktopKeyModifier[];
  combo?: string;
  repeat?: number;
  dryRun?: boolean;
}

export interface PressKeyData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  key: string;
  modifiers: DesktopKeyModifier[];
  repeat: number;
  command: string[];
  exitCode: number | null;
  supportLevel: "full" | "partial";
}

/** Supported canvas/multi-touch gesture kinds for `perform_gesture`. */
export type PerformGestureKind = "draw" | "drag" | "pinch" | "double_tap" | "two_finger_tap" | "sequence";

export type PerformGestureCoordinateMode = "absolute" | "normalized";

export type GestureCoordinateOrigin = "top-left" | "bottom-left";

export interface GestureTrajectorySample {
  x: number;
  y: number;
  /** Relative timestamp in milliseconds (monotonic >= 0). */
  tMs?: number;
  /** Alternative relative timestamp in seconds (monotonic >= 0). */
  timeSeconds?: number;
  pressure?: number;
}

export interface DrawGestureSpec {
  type: "draw";
  points?: UiPoint[];
  samples?: GestureTrajectorySample[];
  coordinateMode?: PerformGestureCoordinateMode;
  coordinateOrigin?: GestureCoordinateOrigin;
  containerBounds?: ScrollOnlyContainerBounds;
  durationMs?: number;
  close?: boolean;
  preDelayMs?: number;
  postDelayMs?: number;
}

export interface DragGestureSpec {
  type: "drag";
  start: UiPoint;
  end: UiPoint;
  coordinateMode?: PerformGestureCoordinateMode;
  containerBounds?: ScrollOnlyContainerBounds;
  durationMs?: number;
  steps?: number;
  holdMs?: number;
  preDelayMs?: number;
  postDelayMs?: number;
}

export interface PinchGestureSpec {
  type: "pinch";
  scale: number;
  center?: UiPoint;
  coordinateMode?: PerformGestureCoordinateMode;
  containerBounds?: ScrollOnlyContainerBounds;
  radius?: number;
  durationMs?: number;
  delta?: number;
  preDelayMs?: number;
  postDelayMs?: number;
}

export interface DoubleTapGestureSpec {
  type: "double_tap";
  point: UiPoint;
  coordinateMode?: PerformGestureCoordinateMode;
  containerBounds?: ScrollOnlyContainerBounds;
  intervalMs?: number;
  preDelayMs?: number;
  postDelayMs?: number;
}

export interface TwoFingerTapGestureSpec {
  type: "two_finger_tap";
  point1: UiPoint;
  point2: UiPoint;
  coordinateMode?: PerformGestureCoordinateMode;
  containerBounds?: ScrollOnlyContainerBounds;
  preDelayMs?: number;
  postDelayMs?: number;
}

export interface SleepGestureStep {
  type: "sleep";
  durationMs: number;
}

export type PerformGestureAtomicSpec =
  | DrawGestureSpec
  | DragGestureSpec
  | PinchGestureSpec
  | DoubleTapGestureSpec
  | TwoFingerTapGestureSpec;

export type PerformGestureSequenceStep = PerformGestureAtomicSpec | SleepGestureStep;

export interface SequenceGestureSpec {
  type: "sequence";
  coordinateMode?: PerformGestureCoordinateMode;
  containerBounds?: ScrollOnlyContainerBounds;
  steps: PerformGestureSequenceStep[];
}

export type PerformGestureSpec = PerformGestureAtomicSpec | SequenceGestureSpec;

export interface PerformGestureInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  /** Target app bundle id for desktop coordinate normalization. */
  appId?: string;
  dryRun?: boolean;
  gesture: PerformGestureSpec;
  settleDelayMs?: number;
}

export interface PerformGestureData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  gestureType: PerformGestureKind;
  coordinateMode: PerformGestureCoordinateMode;
  coordinateScope: "viewport" | "container";
  containerBoundsApplied?: ScrollOnlyContainerBounds;
  resolvedPoints?: UiPoint[];
  segmentDurationsMs?: number[];
  durationMs?: number;
  stepCount?: number;
  commandHistory: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  backendId?: string;
  failedCommandIndex?: number;
  stderrSummary?: string;
}
