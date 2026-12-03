import {
  ensureIosSimulatorEnglishKeyboardFirst,
  type IosSimulatorKeyboardReorderResult,
} from "@mobile-e2e-mcp/adapter-maestro";
import path from "node:path";
import { TOOL_NAMES, type DoctorData, type DoctorInput, type Platform, type ToolResult } from "@mobile-e2e-mcp/contracts";
import type { MobileE2EMcpServer } from "../server.js";
import { auditSelectorContracts } from "./selector-contract-audit.js";
import { parseCliPlatform } from "./types.js";

export interface DoctorCommandOptions {
  json: boolean;
  includeUnavailable: boolean;
  fixKeyboard: boolean;
  platform?: Platform;
  checkSelectors?: string;
  appSource?: string;
  help: boolean;
  error?: string;
}

export interface DoctorCommandDependencies {
  fixIosKeyboard?: (repoRoot: string, deviceId: string) => Promise<IosSimulatorKeyboardReorderResult>;
}

/** Minimum AXe version required for perform_gesture and `axe serve`. */
export const AXE_MIN_VERSION = "2.2.0";
export const AXE_UPGRADE_COMMAND = "brew upgrade cameroncooke/axe/axe";

/** Extract a semver triple from an `axe --version` detail string. */
export function parseAxeVersion(detail: string): string | undefined {
  const match = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(detail ?? "");
  return match ? `${match[1]}.${match[2]}.${match[3]}` : undefined;
}

function compareSemver(left: string, right: string): number {
  const parse = (value: string): number[] => value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
}

/** Machine-readable AXe version warnings derived from doctor checks. */
export function buildVersionWarnings(result: ToolResult<DoctorData>): string[] {
  const axeCheck = result.data?.checks?.find((check) => check.name.toLowerCase() === "axe");
  const version = axeCheck ? parseAxeVersion(axeCheck.detail) : undefined;
  if (!version || compareSemver(version, AXE_MIN_VERSION) >= 0) return [];
  return [
    `AXe ${version} is older than v${AXE_MIN_VERSION}; perform_gesture and axe serve require v2.2+.`,
    `Upgrade: ${AXE_UPGRADE_COMMAND}`,
    "Verify: axe --version",
  ];
}

function printDoctorHelp(): void {
  console.log(`Usage: mobile-e2e-mcp doctor [options]

Check local Android/iOS/macOS toolchains, booted devices, and host readiness.

Options:
  --json                 Print raw structured JSON result
  --include-unavailable  Include unavailable / offline devices in output
  --platform <ios|android|macos>  Scope checks and device probes to one platform
  --fix-keyboard         Reorder booted iOS simulator AppleKeyboards so en_* sits first
  --check-selectors [dir]  Audit flow/journey selectors against app source (default: cwd)
  --app-source <dir>     App source directory used by --check-selectors
  --help, -h             Show this help message`);
}

export function parseDoctorArgs(argv: string[]): DoctorCommandOptions {
  const options: DoctorCommandOptions = {
    json: false,
    includeUnavailable: false,
    fixKeyboard: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--json") {
      options.json = true;
    } else if (arg === "--include-unavailable") {
      options.includeUnavailable = true;
    } else if (arg === "--fix-keyboard") {
      options.fixKeyboard = true;
    } else if (arg === "--platform") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        options.error = "--platform requires a value (ios, android, or macos).";
        return options;
      }
      const parsed = parseCliPlatform(next);
      if (!parsed) {
        options.error = `Invalid --platform "${next}". Expected one of: android, ios, macos.`;
        return options;
      }
      options.platform = parsed;
      i += 1;
    } else if (arg.startsWith("--platform=")) {
      const value = arg.slice("--platform=".length);
      const parsed = parseCliPlatform(value);
      if (!parsed) {
        options.error = `Invalid --platform "${value}". Expected one of: android, ios, macos.`;
        return options;
      }
      options.platform = parsed;
    } else if (arg === "--check-selectors") {
      const next = argv[i + 1];
      options.checkSelectors = next && !next.startsWith("-") ? next : process.cwd();
      if (next && !next.startsWith("-")) i += 1;
    } else if (arg === "--app-source") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        options.error = "--app-source requires a directory path.";
        return options;
      }
      options.appSource = next;
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      options.error = `Unknown option "${arg}". Run "mobile-e2e-mcp doctor --help" for usage.`;
      return options;
    }
  }
  return options;
}

export function formatDoctorReport(result: ToolResult<DoctorData>): string {
  const lines: string[] = [];
  lines.push(`mobile-e2e-mcp doctor — status: ${result.status} (${result.reasonCode})`);
  lines.push("");

  lines.push("Environment checks:");
  for (const check of result.data.checks) {
    const tag = check.status.toUpperCase().padEnd(4, " ");
    lines.push(`  [${tag}] ${check.name}: ${check.detail}`);
  }

  const versionWarnings = buildVersionWarnings(result);
  if (versionWarnings.length > 0) {
    lines.push("");
    lines.push(`AXe version warning (minimum v${AXE_MIN_VERSION}):`);
    for (const warning of versionWarnings) lines.push(`  ${warning}`);
    lines.push(`  $ ${AXE_UPGRADE_COMMAND}`);
    lines.push("  $ axe --version");
  }

  lines.push("");
  const androidDevices = result.data.devices?.android ?? [];
  const iosDevices = result.data.devices?.ios ?? [];
  const macosDevices = result.data.devices?.macos ?? [];
  const showMacos = macosDevices.length > 0 || result.data.platform === "macos";
  lines.push(
    `Devices detected: Android=${androidDevices.length}, iOS=${iosDevices.length}${showMacos ? `, macOS=${macosDevices.length}` : ""}`,
  );
  for (const device of androidDevices) {
    lines.push(`  - [android] ${device.id}${device.name ? ` (${device.name})` : ""} state=${device.state ?? "unknown"}`);
  }
  for (const device of iosDevices) {
    lines.push(`  - [ios]     ${device.id}${device.name ? ` (${device.name})` : ""} state=${device.state ?? "unknown"}`);
  }
  for (const device of macosDevices) {
    lines.push(`  - [macos]   ${device.id}${device.name ? ` (${device.name})` : ""} state=${device.state ?? "unknown"}`);
  }

  const actionableGuidance = (result.data.guidance ?? []).filter((item) => item.status !== "pass");
  if (actionableGuidance.length > 0) {
    lines.push("");
    lines.push("Remediation guidance:");
    for (const item of actionableGuidance) {
      lines.push(`  * ${item.dependency} [${item.platformScope}] (${item.status})`);
      for (const cmd of item.installCommands) {
        lines.push(`      $ ${cmd}`);
      }
      for (const cmd of item.verifyCommands) {
        lines.push(`      $ ${cmd}`);
      }
      for (const hint of item.envHints) {
        lines.push(`      hint:    ${hint}`);
      }
    }
  }

  if (result.nextSuggestions.length > 0) {
    lines.push("");
    lines.push("Next suggestions:");
    for (const suggestion of result.nextSuggestions) {
      lines.push(`  - ${suggestion}`);
    }
  }

  return lines.join("\n");
}

export async function executeDoctor(
  server: MobileE2EMcpServer,
  argv: string[],
  deps: DoctorCommandDependencies = {},
): Promise<number> {
  const options = parseDoctorArgs(argv);
  if (options.help) {
    printDoctorHelp();
    return 0;
  }
  if (options.error) {
    console.error(options.error);
    return 2;
  }

  let result = await server.invoke(TOOL_NAMES.doctor, {
    includeUnavailable: options.includeUnavailable,
    ...(options.platform ? { platform: options.platform } : {}),
  } satisfies DoctorInput);

  let keyboardFixes: IosSimulatorKeyboardReorderResult[] | undefined;
  if (options.fixKeyboard) {
    const fixFn = deps.fixIosKeyboard ?? ensureIosSimulatorEnglishKeyboardFirst;
    const bootedSims = (result.data.devices?.ios ?? []).filter(
      (device) => device.available && device.state?.toLowerCase() === "booted",
    );
    keyboardFixes = [];
    for (const sim of bootedSims) {
      keyboardFixes.push(await fixFn(process.cwd(), sim.id));
    }
    if (keyboardFixes.some((item) => item.changed)) {
      result = await server.invoke(TOOL_NAMES.doctor, {
        includeUnavailable: options.includeUnavailable,
        ...(options.platform ? { platform: options.platform } : {}),
      } satisfies DoctorInput);
    }
  }

  const selectorAudit = options.checkSelectors !== undefined
    ? auditSelectorContracts({
        flowsDir: path.resolve(process.cwd(), options.checkSelectors),
        ...(options.appSource ? { appSourceDir: path.resolve(process.cwd(), options.appSource) } : {}),
      })
    : undefined;

  if (options.json) {
    const versionWarnings = buildVersionWarnings(result);
    console.log(JSON.stringify(
      {
        ...result,
        ...(versionWarnings.length > 0 ? { versionWarnings } : {}),
        ...(keyboardFixes ? { keyboardFixes } : {}),
        ...(selectorAudit ? { selectorAudit } : {}),
      },
      null,
      2,
    ));
  } else {
    console.log(formatDoctorReport(result));
    if (keyboardFixes && keyboardFixes.length > 0) {
      console.log("");
      console.log("Keyboard fixes applied:");
      for (const fix of keyboardFixes) {
        if (fix.error) {
          console.log(`  - [ERR] ${fix.deviceId}: ${fix.error}`);
        } else if (fix.changed) {
          console.log(`  - [FIXED] ${fix.deviceId}: promoted ${fix.keyboards[0]} (was ${fix.previousPrimary ?? "unknown"})`);
        } else {
          console.log(`  - [OK] ${fix.deviceId}: ${fix.keyboards[0] ?? "unchanged"}`);
        }
      }
    }
  }

  if (selectorAudit && !options.json) {
    console.log(
      `Selector audit: ${selectorAudit.matchedSelectors.length}/${selectorAudit.totalSelectorsReferenced} matched, ` +
        `${selectorAudit.missingInAppSource.length} missing, ${selectorAudit.dynamicSelectorsSkipped.length} dynamic skipped.`,
    );
  }
  return result.status === "failed" || selectorAudit?.passed === false ? 1 : 0;
}
