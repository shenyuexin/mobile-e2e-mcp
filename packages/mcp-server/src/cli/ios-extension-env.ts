/**
 * iOS Simulator app-group / share-extension / media / deep-link staging helpers.
 *
 * All simctl invocations go through an injectable executor so the module is
 * testable without a macOS host. No function here mutates global process state.
 */

import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export interface IosSimctlExecResult {
  stdout: string;
  stderr?: string;
  exitCode: number;
}

export type IosSimctlExecFn = (
  command: string,
  args: string[],
) => Promise<IosSimctlExecResult>;

const defaultExecFn: IosSimctlExecFn = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, (error, stdout, stderr) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      resolve({
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        exitCode: typeof code === "number" ? code : error ? 1 : 0,
      });
    });
  });

function describeFailure(command: string[], result: IosSimctlExecResult): string {
  const detail = result.stderr?.trim();
  return `${command.join(" ")} failed (exit ${result.exitCode})${detail ? `: ${detail}` : ""}`;
}

interface ParsedContainerPath {
  groupId?: string;
  containerPath: string;
}

function parseContainerPaths(stdout: string): ParsedContainerPath[] {
  const parsed: ParsedContainerPath[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (path.isAbsolute(trimmed)) {
      parsed.push({ containerPath: trimmed });
      continue;
    }
    const tabIndex = trimmed.indexOf("\t");
    if (tabIndex > 0) {
      const groupId = trimmed.slice(0, tabIndex).trim();
      const containerPath = trimmed.slice(tabIndex + 1).trim();
      if (path.isAbsolute(containerPath)) parsed.push({ groupId, containerPath });
      continue;
    }
    const match = trimmed.match(/^(\S+)\s+(\/.+)$/);
    if (match?.[1] && match[2]) {
      parsed.push({ groupId: match[1], containerPath: match[2] });
    }
  }
  return parsed;
}

/** Resolve an app-group container path via `simctl get_app_container ... groups`. */
export async function resolveIosAppGroupContainer(
  deviceId: string,
  bundleOrGroupId: string,
  groupIdentifier?: string,
  execFn: IosSimctlExecFn = defaultExecFn,
): Promise<string> {
  const command = [
    "xcrun", "simctl", "get_app_container", deviceId, bundleOrGroupId,
    groupIdentifier ?? "groups",
  ];
  const result = await execFn(command[0]!, command.slice(1));
  if (result.exitCode !== 0) {
    throw new Error(describeFailure(command, result));
  }
  const parsed = parseContainerPaths(result.stdout);
  if (parsed.length === 0) {
    throw new Error(`No container path resolved for '${bundleOrGroupId}' on device '${deviceId}'.`);
  }
  if (groupIdentifier) {
    const match = parsed.find((entry) => entry.groupId === groupIdentifier);
    if (!match) {
      throw new Error(
        `App group '${groupIdentifier}' was not found in simctl output for '${bundleOrGroupId}'.`,
      );
    }
    return match.containerPath;
  }
  return parsed[0]!.containerPath;
}

export interface StageFilesIntoIosContainerInput {
  deviceId: string;
  bundleId: string;
  containerType?: "data" | "groups";
  groupId?: string;
  files: Array<{ sourcePath: string; relativeDestPath: string }>;
  execFn?: IosSimctlExecFn;
}

export interface StageFilesIntoIosContainerResult {
  containerRoot: string;
  stagedPaths: string[];
}

/** Copy fixture files into an app data or app-group container. */
export async function stageFilesIntoIosContainer(
  input: StageFilesIntoIosContainerInput,
): Promise<StageFilesIntoIosContainerResult> {
  const execFn = input.execFn ?? defaultExecFn;
  const containerType = input.containerType ?? "data";
  let containerRoot: string;
  if (containerType === "groups") {
    containerRoot = await resolveIosAppGroupContainer(
      input.deviceId, input.bundleId, input.groupId, execFn,
    );
  } else {
    const command = [
      "xcrun", "simctl", "get_app_container", input.deviceId, input.bundleId, "data",
    ];
    const result = await execFn(command[0]!, command.slice(1));
    if (result.exitCode !== 0) {
      throw new Error(describeFailure(command, result));
    }
    containerRoot = result.stdout.trim();
    if (!path.isAbsolute(containerRoot)) {
      throw new Error(`Invalid container root '${containerRoot}' for '${input.bundleId}'.`);
    }
  }

  const stagedPaths: string[] = [];
  for (const file of input.files) {
    const relativeDestPath = file.relativeDestPath;
    if (!relativeDestPath || path.isAbsolute(relativeDestPath)) {
      throw new Error(`relativeDestPath must be a non-empty relative path: '${relativeDestPath}'.`);
    }
    const destination = path.resolve(containerRoot, relativeDestPath);
    const relative = path.relative(containerRoot, destination);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`relativeDestPath escapes the container root: '${relativeDestPath}'.`);
    }
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(file.sourcePath, destination);
    stagedPaths.push(destination);
  }
  return { containerRoot, stagedPaths };
}

export interface AddMediaToIosSimulatorInput {
  deviceId: string;
  mediaPaths: string[];
  execFn?: IosSimctlExecFn;
}

/** Add media assets to the simulator photo library. */
export async function addMediaToIosSimulator(
  input: AddMediaToIosSimulatorInput,
): Promise<{ addedCount: number; command: string[] }> {
  if (!Array.isArray(input.mediaPaths) || input.mediaPaths.length === 0) {
    throw new Error("mediaPaths must contain at least one path.");
  }
  const command = ["xcrun", "simctl", "addmedia", input.deviceId, ...input.mediaPaths];
  const result = await (input.execFn ?? defaultExecFn)(command[0]!, command.slice(1));
  if (result.exitCode !== 0) {
    throw new Error(describeFailure(command, result));
  }
  return { addedCount: input.mediaPaths.length, command };
}

export interface OpenIosDeepLinkInput {
  deviceId: string;
  url: string;
  execFn?: IosSimctlExecFn;
}

/** Open a URL scheme on the target simulator. */
export async function openIosDeepLink(
  input: OpenIosDeepLinkInput,
): Promise<{ url: string; command: string[] }> {
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input.url ?? "")) {
    throw new Error(`Invalid deep link URL '${input.url}'.`);
  }
  const command = ["xcrun", "simctl", "openurl", input.deviceId, input.url];
  const result = await (input.execFn ?? defaultExecFn)(command[0]!, command.slice(1));
  if (result.exitCode !== 0) {
    throw new Error(describeFailure(command, result));
  }
  return { url: input.url, command };
}

export interface SetIosSimulatorPermissionInput {
  deviceId: string;
  bundleId: string;
  service: string;
  action: "grant" | "revoke" | "reset";
  execFn?: IosSimctlExecFn;
}

/** Grant, revoke, or reset a privacy service for an app on the simulator. */
export async function setIosSimulatorPermission(
  input: SetIosSimulatorPermissionInput,
): Promise<{ action: string; service: string; bundleId: string; command: string[] }> {
  if (!["grant", "revoke", "reset"].includes(input.action)) {
    throw new Error(`Invalid privacy action '${input.action}'.`);
  }
  if (!input.service?.trim() || !input.bundleId?.trim()) {
    throw new Error("service and bundleId must be non-empty.");
  }
  const command = [
    "xcrun", "simctl", "privacy", input.deviceId, input.action, input.service, input.bundleId,
  ];
  const result = await (input.execFn ?? defaultExecFn)(command[0]!, command.slice(1));
  if (result.exitCode !== 0) {
    throw new Error(describeFailure(command, result));
  }
  return { action: input.action, service: input.service, bundleId: input.bundleId, command };
}
