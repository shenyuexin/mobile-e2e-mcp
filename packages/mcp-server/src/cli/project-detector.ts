import { type Dirent, existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { assertNever, type Platform, type RunnerProfile } from "@mobile-e2e-mcp/contracts";

/** Project family detected from on-disk files. */
export type DetectedProjectKind =
  | "flutter"
  | "react-native"
  | "expo"
  | "ios"
  | "android"
  | "native_macos"
  | "unknown";

/** Deterministic project detection result used as `init` defaults. */
export interface DetectedProject {
  kind: DetectedProjectKind;
  platform?: Platform;
  appId?: string;
  runnerProfile?: RunnerProfile;
  buildCommand?: string;
  /** Files that positively contributed to the detection. */
  evidence: string[];
}

function firstExisting(cwd: string, candidates: string[]): string | undefined {
  return candidates.find((candidate) => existsSync(join(cwd, candidate)));
}

function readTextSafe(filePath: string): string {
  try {
    return readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}

function findFiles(cwd: string, predicate: (relativePath: string) => boolean, maxDepth = 3): string[] {
  const found: string[] = [];
  const walk = (directory: string, relative: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "build") continue;
        walk(join(directory, entry.name), childRelative, depth + 1);
      } else if (predicate(childRelative)) {
        found.push(childRelative);
      }
    }
  };
  walk(cwd, "", 0);
  return found.sort();
}

function matchAppId(text: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function isMacOSOnlyPbxproj(cwd: string, relativePath: string): boolean {
  const text = readTextSafe(join(cwd, relativePath));
  return /SDKROOT\s*=\s*macosx\b/.test(text) && !text.includes("iphoneos");
}

function readJsonSafe(filePath: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readTextSafe(filePath)) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function detectedRunnerProfile(platform: Platform): RunnerProfile {
  switch (platform) {
    case "android":
      return "native_android";
    case "ios":
      return "native_ios";
    case "macos":
      return "native_macos";
    default:
      return assertNever(platform, "detectedRunnerProfile");
  }
}

function detectedBuildCommand(platform: Platform, isExpo: boolean): string {
  switch (platform) {
    case "android":
      return isExpo ? "npx expo run:android" : "npx react-native run-android";
    case "ios":
      return isExpo ? "npx expo run:ios" : "npx react-native run-ios";
    case "macos":
      // No desktop project auto-detection in Phase 0; explicit boundary for completeness.
      return "swift build";
    default:
      return assertNever(platform, "detectedBuildCommand");
  }
}

function record(obj: Record<string, unknown>, path: string[]): string | undefined {
  let current: unknown = obj;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" && current.length > 0 ? current : undefined;
}

/**
 * Detect the app family from well-known project files.
 * All signals are deterministic file reads — no device interaction.
 */
export function detectProject(cwd: string): DetectedProject {
  const pubspec = firstExisting(cwd, ["pubspec.yaml"]);
  const androidGradle = firstExisting(cwd, [
    "android/app/build.gradle",
    "android/app/build.gradle.kts",
    "app/build.gradle",
    "app/build.gradle.kts",
  ]);
  const manifest = findFiles(cwd, (p) => p.endsWith("AndroidManifest.xml")).find((p) =>
    p === "AndroidManifest.xml" || p.includes("src/main/AndroidManifest.xml"),
  );
  const allPbxproj = findFiles(cwd, (p) => p.endsWith(".xcodeproj/project.pbxproj"));
  const pbxproj = allPbxproj[0];
  const iosPbxproj = allPbxproj.find((candidate) => !isMacOSOnlyPbxproj(cwd, candidate));
  const infoPlist = firstExisting(cwd, ["ios/Info.plist", "Info.plist"]);
  const appConfig = firstExisting(cwd, ["app.config.json", "app.json"]);
  const macOSProject = allPbxproj.find((candidate) => isMacOSOnlyPbxproj(cwd, candidate));
  const packageSwift = firstExisting(cwd, ["Package.swift"]);
  const packageSwiftText = packageSwift ? readTextSafe(join(cwd, packageSwift)) : "";

  const gradleText = androidGradle ? readTextSafe(join(cwd, androidGradle)) : "";
  const manifestText = manifest ? readTextSafe(join(cwd, manifest)) : "";
  const iosProject = iosPbxproj ?? pbxproj;
  const pbxText = iosProject ? readTextSafe(join(cwd, iosProject)) : "";
  const plistText = infoPlist ? readTextSafe(join(cwd, infoPlist)) : "";
  const androidAppId = matchAppId(gradleText, [
    /applicationId\s*=?\s*["']([^"']+)["']/,
    /namespace\s*=?\s*["']([^"']+)["']/,
  ]) ?? matchAppId(manifestText, [/package\s*=\s*["']([^"']+)["']/]);
  const iosAppId = matchAppId(pbxText, [/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*["']?([^;"']+)["']?/])
    ?? matchAppId(plistText, [/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/]);

  // Flutter: pubspec plus native project folders/configs.
  if (pubspec && (androidGradle || pbxproj || existsSync(join(cwd, "android")) || existsSync(join(cwd, "ios")))) {
    const evidence = [pubspec, ...(androidGradle ? [androidGradle] : []), ...(pbxproj ? [pbxproj] : [])];
    const hasAndroid = Boolean(androidGradle || existsSync(join(cwd, "android")));
    return {
      kind: "flutter",
      platform: hasAndroid ? "android" : "ios",
      ...(androidAppId || iosAppId ? { appId: androidAppId ?? iosAppId } : {}),
      runnerProfile: "flutter_android",
      buildCommand: hasAndroid ? "flutter build apk --debug" : "flutter build ios --debug --no-codesign",
      evidence,
    };
  }

  // React Native / Expo: JS app config is authoritative over native folders.
  if (appConfig) {
    const parsed = readJsonSafe(join(cwd, appConfig));
    const rootConfig = parsed ?? {};
    const expo = rootConfig.expo;
    const isExpo = expo !== undefined || appConfig === "app.config.json";
    const expoObj = (expo && typeof expo === "object" ? expo : rootConfig) as Record<string, unknown>;
    const androidPackage = record(expoObj, ["android", "package"]) ?? record(expoObj, ["package"]);
    const iosBundle = record(expoObj, ["ios", "bundleIdentifier"]);
    const appId = androidPackage ?? iosBundle ?? androidAppId ?? iosAppId;
    const platform: Platform = iosBundle && !androidPackage ? "ios" : "android";
    return {
      kind: isExpo ? "expo" : "react-native",
      platform,
      ...(appId ? { appId } : {}),
      runnerProfile: detectedRunnerProfile(platform),
      buildCommand: detectedBuildCommand(platform, isExpo),
      evidence: [appConfig],
    };
  }

  // Mobile platforms take precedence in dual-target repositories.
  if (iosPbxproj || infoPlist) {
    return {
      kind: "ios",
      platform: "ios",
      ...(iosAppId ? { appId: iosAppId } : {}),
      runnerProfile: "native_ios",
      buildCommand: "xcodebuild -configuration Debug build",
      evidence: [iosProject, infoPlist].filter((item): item is string => Boolean(item)),
    };
  }

  if (androidGradle || manifest) {
    return {
      kind: "android",
      platform: "android",
      ...(androidAppId ? { appId: androidAppId } : {}),
      runnerProfile: "native_android",
      buildCommand: "./gradlew assembleDebug",
      evidence: [androidGradle, manifest].filter((item): item is string => Boolean(item)),
    };
  }

  // Native macOS desktop project: AppKit/SwiftUI Xcode target or SwiftPM package.
  if (macOSProject) {
    const projectText = readTextSafe(join(cwd, macOSProject));
    const rawAppId = matchAppId(projectText, [/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([^;"']+)"?/]);
    const appId = rawAppId && !rawAppId.includes("$(") ? rawAppId : undefined;
    const projectDir = dirname(macOSProject);
    const scheme = basename(projectDir, ".xcodeproj");
    return {
      kind: "native_macos",
      platform: "macos",
      ...(appId ? { appId } : {}),
      runnerProfile: detectedRunnerProfile("macos"),
      buildCommand: `xcodebuild -project ${projectDir} -scheme ${scheme} -destination 'platform=macOS' build`,
      evidence: [macOSProject],
    };
  }
  if (packageSwift && /import\s+(?:AppKit|SwiftUI)/.test(packageSwiftText) && /\.macOS\s*\(/.test(packageSwiftText)) {
    return {
      kind: "native_macos",
      platform: "macos",
      runnerProfile: detectedRunnerProfile("macos"),
      buildCommand: "swift build",
      evidence: [packageSwift],
    };
  }

  return { kind: "unknown", evidence: [] };
}
