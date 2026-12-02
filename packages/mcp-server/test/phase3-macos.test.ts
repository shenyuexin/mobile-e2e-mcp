import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { InspectUiNode } from "@mobile-e2e-mcp/contracts";
import { auditUiNodes } from "@mobile-e2e-mcp/adapter-maestro";
import {
  getUiAuditProfile,
} from "../../adapter-maestro/src/ui-audit-model.ts";
import {
  resetMacosAxHelperBinaryPathForTesting,
  resolveHelperSourceLocation,
  resolveMacosAxHelperBinary,
} from "../../adapter-maestro/src/macos-ax-helper-runtime.ts";
import {
  resetExecuteRunnerForTesting,
  setExecuteRunnerForTesting,
} from "../../adapter-maestro/src/runtime-shared.ts";
import { detectProject } from "../src/cli/project-detector.ts";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";

const BUNDLE_ID = "com.mobilee2e.macos.phase3";
const FLOW = `appId: ${BUNDLE_ID}\n---\n- assertVisible: INK_OVERLAY_READY\n`;

async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; stdout: string; stderr: string }> {
  const originalLog = console.log;
  const originalError = console.error;
  let stdout = "";
  let stderr = "";
  console.log = (...args: unknown[]) => {
    stdout += `${args.map((arg) => String(arg)).join(" ")}\n`;
  };
  console.error = (...args: unknown[]) => {
    stderr += `${args.map((arg) => String(arg)).join(" ")}\n`;
  };
  try {
    return { result: await fn(), stdout, stderr };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

test("external workspace verify resolves macos flows from cwd without M2E_WORK_DIR", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase3-external-"));
  await mkdir(path.join(dir, ".e2e", "flows", "mac"), { recursive: true });
  await writeFile(path.join(dir, ".e2e", "flows", "mac", "01.yaml"), FLOW, "utf8");
  await writeFile(
    path.join(dir, ".e2e", "config.yaml"),
    `version: 1\nplatform: macos\nappId: ${BUNDLE_ID}\ndeviceId: macos-local\nrunnerProfile: native_macos\n`,
    "utf8",
  );
  const previousWorkDir = process.env.M2E_WORK_DIR;
  const previousEvidenceDir = process.env.MCP_EVIDENCE_DIR;
  delete process.env.M2E_WORK_DIR;
  delete process.env.MCP_EVIDENCE_DIR;
  try {
    const out = await captureConsole(() =>
      runUnifiedCli(
        ["verify", "--platform", "macos", "--flows", ".e2e/flows/mac", "--dry-run", "--json"],
        {},
        dir,
      ),
    );
    assert.equal(out.result, 0, `verify failed: ${out.stderr}\n${out.stdout}`);
    const summary = JSON.parse(out.stdout);
    assert.equal(summary.overallStatus, "passed");
    assert.equal(summary.platform, "macos");
    assert.equal(summary.deviceId, "macos-local");
    assert.equal(summary.flows.total, 1);
    assert.equal(summary.flows.failed, 0);
  } finally {
    if (previousWorkDir !== undefined) process.env.M2E_WORK_DIR = previousWorkDir;
    if (previousEvidenceDir !== undefined) process.env.MCP_EVIDENCE_DIR = previousEvidenceDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("macOS AX helper resolves source from the installed module and caches outside external workspaces", async () => {
  const externalDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase3-helper-"));
  const cacheDir = path.join(os.tmpdir(), `m2e-phase3-helper-cache-${Date.now()}`);
  const previousCacheDir = process.env.M2E_MACOS_AX_HELPER_CACHE_DIR;
  process.env.M2E_MACOS_AX_HELPER_CACHE_DIR = cacheDir;
  resetMacosAxHelperBinaryPathForTesting();
  setExecuteRunnerForTesting(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  try {
    const binary = await resolveMacosAxHelperBinary(externalDir);
    assert.equal(binary.startsWith(cacheDir), true);
    assert.equal(binary.startsWith(externalDir), false);
    assert.match(binary, /macos-ax-helper-test-stub$/);

    const source = resolveHelperSourceLocation(externalDir);
    assert.equal(source.isRepoLocal, false);
    assert.ok(source.sourcePath.endsWith(path.join("runner", "macos-ax-helper", "main.swift")));
  } finally {
    resetExecuteRunnerForTesting();
    resetMacosAxHelperBinaryPathForTesting();
    if (previousCacheDir !== undefined) process.env.M2E_MACOS_AX_HELPER_CACHE_DIR = previousCacheDir;
    else delete process.env.M2E_MACOS_AX_HELPER_CACHE_DIR;
    await rm(externalDir, { recursive: true, force: true });
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("macOS HIG audit profile covers AppKit controls and exempts container classes from edge clips", () => {
  const profile = getUiAuditProfile("macos");
  assert.equal(profile.guidelineName, "macOS HIG 28pt pointer target");
  assert.equal(profile.minTouchTargetPt, 28);
  for (const role of ["menubaritem", "popupbutton", "radiobutton"]) {
    assert.equal(profile.interactiveClassNames.has(role), true);
  }

  const nodes: InspectUiNode[] = [
    { className: "Application", clickable: false, enabled: true, scrollable: false, depth: 0, bounds: "[0,0][1200,800]" },
    { className: "ScrollArea", clickable: false, enabled: true, scrollable: true, depth: 1, bounds: "[1180,0][1260,400]" },
    { className: "Outline", clickable: false, enabled: true, scrollable: true, depth: 1, bounds: "[1160,0][1260,400]" },
    { className: "PopUpButton", resourceId: "format.style", clickable: true, enabled: true, scrollable: false, depth: 2, bounds: "[20,20][64,56]" },
  ];
  const report = auditUiNodes(nodes, {
    platform: "macos",
    surfaceName: "workbench",
    screenWidth: 1200,
    screenHeight: 800,
  });
  assert.equal(report.edgeClipping.length, 0);
  assert.equal(report.smallTargets.length, 0);
  assert.equal(report.visibleInteractiveCount, 1);
});

test("detectProject recognizes native macOS Xcode and SwiftPM projects", async () => {
  const xcodeDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase3-xcode-"));
  const spmDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase3-spm-"));
  try {
    const projectDir = path.join(xcodeDir, "SampleDesktopApp.xcodeproj");
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      path.join(projectDir, "project.pbxproj"),
      `// !$*UTF8*$!\n{\n\tbuildSettings = {\n\t\tSDKROOT = macosx;\n\t\tPRODUCT_BUNDLE_IDENTIFIER = com.example.sampledesktop.mac;\n\t};\n}\n`,
      "utf8",
    );
    const detectedXcode = detectProject(xcodeDir);
    assert.equal(detectedXcode.kind, "native_macos");
    assert.equal(detectedXcode.platform, "macos");
    assert.equal(detectedXcode.runnerProfile, "native_macos");
    assert.equal(detectedXcode.appId, "com.example.sampledesktop.mac");
    assert.match(detectedXcode.buildCommand ?? "", /-destination 'platform=macOS' build$/);

    await writeFile(
      path.join(spmDir, "Package.swift"),
      `// swift-tools-version: 5.9\nimport PackageDescription\nimport AppKit\nlet package = Package(name: "MacApp", platforms: [.macOS(.v13)])\n`,
      "utf8",
    );
    const detectedSpm = detectProject(spmDir);
    assert.equal(detectedSpm.kind, "native_macos");
    assert.equal(detectedSpm.platform, "macos");
    assert.equal(detectedSpm.buildCommand, "swift build");
  } finally {
    await rm(xcodeDir, { recursive: true, force: true });
    await rm(spmDir, { recursive: true, force: true });
  }
});

test("detectProject keeps mobile-first precedence in dual iOS/macOS and Android/macOS repos", async () => {
  const iosDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase3-dual-ios-"));
  const androidDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase3-dual-android-"));
  try {
    const macProject = path.join(iosDir, "AMacDesktop.xcodeproj");
    const iosProject = path.join(iosDir, "ZiOSApp.xcodeproj");
    await mkdir(macProject, { recursive: true });
    await mkdir(iosProject, { recursive: true });
    await writeFile(
      path.join(macProject, "project.pbxproj"),
      `SDKROOT = macosx;\nPRODUCT_BUNDLE_IDENTIFIER = com.example.mac;\n`,
      "utf8",
    );
    await writeFile(
      path.join(iosProject, "project.pbxproj"),
      `SDKROOT = iphoneos;\nPRODUCT_BUNDLE_IDENTIFIER = com.example.ios;\n`,
      "utf8",
    );
    const detectedIos = detectProject(iosDir);
    assert.equal(detectedIos.kind, "ios");
    assert.equal(detectedIos.platform, "ios");
    assert.equal(detectedIos.appId, "com.example.ios");
    assert.equal(detectedIos.evidence.some((item) => item.includes("ZiOSApp.xcodeproj")), true);

    const androidGradle = path.join(androidDir, "android", "app");
    await mkdir(androidGradle, { recursive: true });
    await writeFile(path.join(androidGradle, "build.gradle"), `applicationId "com.example.android"\n`, "utf8");
    const macOnlyProject = path.join(androidDir, "AMacDesktop.xcodeproj");
    await mkdir(macOnlyProject, { recursive: true });
    await writeFile(
      path.join(macOnlyProject, "project.pbxproj"),
      `SDKROOT = macosx;\nPRODUCT_BUNDLE_IDENTIFIER = com.example.mac;\n`,
      "utf8",
    );
    const detectedAndroid = detectProject(androidDir);
    assert.equal(detectedAndroid.kind, "android");
    assert.equal(detectedAndroid.platform, "android");
    assert.equal(detectedAndroid.appId, "com.example.android");
  } finally {
    await rm(iosDir, { recursive: true, force: true });
    await rm(androidDir, { recursive: true, force: true });
  }
});
