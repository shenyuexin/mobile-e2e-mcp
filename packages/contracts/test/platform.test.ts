import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertNever,
  getPlatformDescriptor,
  isSupportedPlatform,
  PLATFORM_DESCRIPTORS,
  SUPPORTED_PLATFORMS,
} from "../src/index.ts";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("SUPPORTED_PLATFORMS is the exhaustive android/ios/macos source of truth", () => {
  assert.deepEqual(SUPPORTED_PLATFORMS, ["android", "ios", "macos"]);
  for (const platform of SUPPORTED_PLATFORMS) {
    assert.equal(isSupportedPlatform(platform), true);
  }
  for (const value of ["windows", "", undefined, null, 42]) {
    assert.equal(isSupportedPlatform(value), false);
  }
});

test("getPlatformDescriptor returns macOS desktop metadata and exhaustive descriptors", () => {
  const macos = getPlatformDescriptor("macos");
  assert.equal(macos.platform, "macos");
  assert.equal(macos.formFactor, "desktop");
  assert.equal(macos.uiTreeFormat, "apple_ax_json");
  assert.equal(macos.uiDumpExtension, "json");
  assert.equal(macos.defaultRunnerProfile, "native_macos");
  assert.equal(macos.defaultDeviceId, "macos-local");
  assert.equal(macos.supportsMobileTouchGestures, false);

  assert.deepEqual(Object.keys(PLATFORM_DESCRIPTORS).sort(), ["android", "ios", "macos"]);
  assert.equal(getPlatformDescriptor("android").uiTreeFormat, "android_xml");
  assert.equal(getPlatformDescriptor("ios").uiTreeFormat, "apple_ax_json");
});

test("assertNever throws with context for unexpected values", () => {
  assert.throws(() => assertNever("windows" as never, "testSwitch"), /Unhandled case in testSwitch: windows/);
});

test("platform JSON schemas advertise macOS alongside android and ios", async () => {
  const schemaPaths = [
    "session.schema.json",
    "tool-data-schemas/describe_capabilities.schema.json",
    "tool-data-schemas/get_session_state.schema.json",
  ];
  for (const schemaPath of schemaPaths) {
    const raw = await readFile(path.resolve(packageRoot, schemaPath), "utf8");
    const schema = JSON.parse(raw) as {
      properties: { platform?: { enum?: string[] } };
      definitions?: Record<string, { properties?: { platform?: { enum?: string[] } } }>;
    };
    const platformEnum = schema.properties.platform?.enum;
    assert.ok(platformEnum, `${schemaPath} must declare a platform enum`);
    assert.deepEqual(platformEnum, ["android", "ios", "macos"]);
  }
});
