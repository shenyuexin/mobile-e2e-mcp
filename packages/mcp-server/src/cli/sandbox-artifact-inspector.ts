/**
 * Binary validation of artifacts exported from an app sandbox (documents,
 * audio recordings, video, screenshots). Pure Node `fs`/`Buffer` parsing keeps
 * this usable without external binaries.
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

export type ArtifactKind = "pdf" | "wav" | "mp4" | "m4a" | "png" | "jpeg";

export interface ArtifactInspectorExpectations {
  kind?: ArtifactKind;
  minBytes?: number;
  minPages?: number;
  maxPages?: number;
  minDurationMs?: number;
  minWidth?: number;
  minHeight?: number;
}

export interface ArtifactInspectionResult {
  passed: boolean;
  exists: boolean;
  filePath: string;
  detectedKind: string;
  sizeBytes: number;
  metadata: Record<string, unknown>;
  violations: string[];
}

export interface ArtifactExecResult {
  stdout: string;
  stderr?: string;
  exitCode?: number;
}

export type ArtifactExecFn = (command: string, args: string[]) => Promise<ArtifactExecResult>;

function readAscii(buffer: Buffer, offset: number, length: number): string {
  return buffer.subarray(offset, offset + length).toString("latin1");
}

function detectKind(buffer: Buffer): ArtifactKind | "unknown" {
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (readAscii(buffer, 0, 4) === "RIFF" && readAscii(buffer, 8, 4) === "WAVE") return "wav";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "jpeg";
  if (readAscii(buffer, 4, 4) === "ftyp") {
    const brand = readAscii(buffer, 8, 4);
    return brand.startsWith("M4A") || brand === "mp42" ? "m4a" : "mp4";
  }
  return "unknown";
}

function inspectPdf(buffer: Buffer, violations: string[]): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (!buffer.subarray(0, 5).toString("latin1").startsWith("%PDF-")) {
    violations.push("PDF header '%PDF-' is missing.");
  }
  const tail = buffer.subarray(Math.max(0, buffer.length - 2048)).toString("latin1");
  if (!tail.includes("%%EOF")) {
    violations.push("PDF EOF marker '%%EOF' is missing near the tail.");
  }
  const pages = (buffer.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
  metadata.pages = pages;
  return metadata;
}

function inspectWav(buffer: Buffer, violations: string[]): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (readAscii(buffer, 0, 4) !== "RIFF" || readAscii(buffer, 8, 4) !== "WAVE") {
    violations.push("WAV file must start with 'RIFF' and contain 'WAVE'.");
    return metadata;
  }
  let offset = 12;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  let bitsPerSample: number | undefined;
  let byteRate: number | undefined;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = readAscii(buffer, offset, 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + size > buffer.length) break;
    if (id === "fmt " && size >= 16) {
      channels = buffer.readUInt16LE(body + 2);
      sampleRate = buffer.readUInt32LE(body + 4);
      byteRate = buffer.readUInt32LE(body + 8);
      bitsPerSample = buffer.readUInt16LE(body + 14);
    }
    if (id === "data") dataSize = size;
    offset = body + size + (size % 2);
  }
  if (channels === undefined || byteRate === undefined || dataSize === 0) {
    violations.push("WAV file is missing valid 'fmt ' or non-empty 'data' chunks.");
    return metadata;
  }
  metadata.channels = channels;
  metadata.sampleRate = sampleRate;
  metadata.bitsPerSample = bitsPerSample;
  metadata.byteRate = byteRate;
  metadata.dataBytes = dataSize;
  metadata.durationMs = Math.round((dataSize / byteRate) * 1000);
  return metadata;
}

function readMvhd(buffer: Buffer): { timescale: number; durationMs: number } | undefined {
  const marker = buffer.indexOf(Buffer.from("mvhd", "latin1"));
  if (marker < 0 || marker + 32 > buffer.length) return undefined;
  const version = buffer[marker + 4];
  if (version === 0) {
    const timescale = buffer.readUInt32BE(marker + 16);
    const duration = buffer.readUInt32BE(marker + 20);
    return timescale > 0 ? { timescale, durationMs: Math.round((duration / timescale) * 1000) } : undefined;
  }
  if (version === 1) {
    const timescale = buffer.readUInt32BE(marker + 24);
    const duration = Number(buffer.readBigUInt64BE(marker + 28));
    return timescale > 0 ? { timescale, durationMs: Math.round((duration / timescale) * 1000) } : undefined;
  }
  return undefined;
}

function inspectIsoBmff(buffer: Buffer, violations: string[]): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (readAscii(buffer, 4, 4) !== "ftyp") {
    violations.push("MP4/M4A file is missing the top-level 'ftyp' box.");
  } else {
    metadata.majorBrand = readAscii(buffer, 8, 4).trim() || undefined;
  }
  let offset = 0;
  let hasData = false;
  let hasMoov = false;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset);
    const type = readAscii(buffer, offset + 4, 4);
    if (size < 8) break;
    if (type === "mdat" && size > 8) hasData = true;
    if (type === "moov") hasMoov = true;
    offset += size;
  }
  if (!hasData) violations.push("MP4/M4A file has no non-empty 'mdat' box.");
  if (!hasMoov) violations.push("MP4/M4A file has no 'moov' box.");
  const mvhd = readMvhd(buffer);
  if (!mvhd) {
    violations.push("MP4/M4A file has no readable 'mvhd' timing box.");
  } else {
    metadata.timescale = mvhd.timescale;
    metadata.durationMs = mvhd.durationMs;
  }
  return metadata;
}

function inspectImage(buffer: Buffer, kind: "png" | "jpeg", violations: string[]): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (kind === "png") {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!buffer.subarray(0, 8).equals(signature)) violations.push("PNG signature is invalid.");
    if (readAscii(buffer, 12, 4) !== "IHDR" || buffer.length < 24) {
      violations.push("PNG 'IHDR' chunk is missing.");
      return metadata;
    }
    metadata.width = buffer.readUInt32BE(16);
    metadata.height = buffer.readUInt32BE(20);
    return metadata;
  }

  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    violations.push("JPEG SOI marker 0xFFD8 is missing.");
    return metadata;
  }
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xc0 || marker === 0xc2) {
      metadata.height = buffer.readUInt16BE(offset + 5);
      metadata.width = buffer.readUInt16BE(offset + 7);
      return metadata;
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) break;
    offset += 2 + length;
  }
  violations.push("JPEG SOF0/SOF2 dimensions could not be read.");
  return metadata;
}

/** Validates an exported artifact and returns structured CI-friendly metadata. */
export function inspectExportedArtifact(
  filePath: string,
  expectations: ArtifactInspectorExpectations = {},
): ArtifactInspectionResult {
  const base: ArtifactInspectionResult = {
    passed: false,
    exists: false,
    filePath,
    detectedKind: "unknown",
    sizeBytes: 0,
    metadata: {},
    violations: [],
  };
  if (!existsSync(filePath)) {
    return { ...base, violations: [`File not found: ${filePath}`] };
  }
  const sizeBytes = statSync(filePath).size;
  const buffer = readFileSync(filePath);
  const detectedKind = expectations.kind && expectations.kind !== detectKind(buffer)
    ? expectations.kind
    : detectKind(buffer);
  const violations: string[] = [];
  if (expectations.minBytes !== undefined && sizeBytes < expectations.minBytes) {
    violations.push(`File size ${sizeBytes} bytes is below minimum ${expectations.minBytes}.`);
  }
  if (expectations.kind && detectedKind !== expectations.kind) {
    violations.push(`Expected artifact kind '${expectations.kind}' but detected '${detectKind(buffer)}'.`);
  }

  let metadata: Record<string, unknown> = {};
  switch (detectedKind) {
    case "pdf":
      metadata = inspectPdf(buffer, violations);
      break;
    case "wav":
      metadata = inspectWav(buffer, violations);
      break;
    case "mp4":
    case "m4a":
      metadata = inspectIsoBmff(buffer, violations);
      break;
    case "png":
    case "jpeg":
      metadata = inspectImage(buffer, detectedKind, violations);
      break;
    default:
      violations.push("Unrecognized artifact binary format.");
  }

  if (expectations.minPages !== undefined && typeof metadata.pages === "number" && metadata.pages < expectations.minPages) {
    violations.push(`Page count ${metadata.pages} is below minimum ${expectations.minPages}.`);
  }
  if (expectations.maxPages !== undefined && typeof metadata.pages === "number" && metadata.pages > expectations.maxPages) {
    violations.push(`Page count ${metadata.pages} exceeds maximum ${expectations.maxPages}.`);
  }
  if (expectations.minDurationMs !== undefined && typeof metadata.durationMs === "number" && metadata.durationMs < expectations.minDurationMs) {
    violations.push(`Duration ${metadata.durationMs}ms is below minimum ${expectations.minDurationMs}ms.`);
  }
  if (expectations.minWidth !== undefined && typeof metadata.width === "number" && metadata.width < expectations.minWidth) {
    violations.push(`Width ${metadata.width}px is below minimum ${expectations.minWidth}px.`);
  }
  if (expectations.minHeight !== undefined && typeof metadata.height === "number" && metadata.height < expectations.minHeight) {
    violations.push(`Height ${metadata.height}px is below minimum ${expectations.minHeight}px.`);
  }

  return {
    passed: violations.length === 0,
    exists: true,
    filePath,
    detectedKind,
    sizeBytes,
    metadata,
    violations,
  };
}

const defaultExecFn: ArtifactExecFn = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout, stderr) => {
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });

/** Resolves an app's container path via `xcrun simctl get_app_container`. */
export async function resolveIosSimulatorAppDataPath(
  deviceId: string,
  bundleId: string,
  container: "data" | "app" | "groups" = "data",
  execFn: ArtifactExecFn = defaultExecFn,
): Promise<string> {
  const result = await execFn("xcrun", ["simctl", "get_app_container", deviceId, bundleId, container]);
  const resolved = result.stdout.trim();
  if (!resolved) {
    throw new Error(`Unable to resolve app container for '${bundleId}' on device '${deviceId}'.`);
  }
  return resolved;
}
