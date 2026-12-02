import assert from "node:assert/strict";
import test from "node:test";
import { SUPPORTED_PLATFORMS } from "@mobile-e2e-mcp/contracts";
import { buildCapabilityProfile } from "../src/capability-model.ts";

test("Android capability profile includes wait_for_ui_stable", () => {
  const profile = buildCapabilityProfile("android");
  const tool = profile.toolCapabilities.find((t) => t.toolName === "wait_for_ui_stable");
  assert.ok(tool, "wait_for_ui_stable should be in Android tool capabilities");
  assert.equal(tool?.supportLevel, "full");
});

test("iOS capability profile includes wait_for_ui_stable", () => {
  const profile = buildCapabilityProfile("ios");
  const tool = profile.toolCapabilities.find((t) => t.toolName === "wait_for_ui_stable");
  assert.ok(tool, "wait_for_ui_stable should be in iOS tool capabilities");
  assert.equal(tool?.supportLevel, "full");
});

test("Android ui_inspection group includes wait_for_ui_stable", () => {
  const profile = buildCapabilityProfile("android");
  const group = profile.groups.find((g) => g.groupName === "ui_inspection");
  assert.ok(group, "ui_inspection group should exist");
  assert.ok(group?.toolNames.includes("wait_for_ui_stable"), "ui_inspection should include wait_for_ui_stable");
});

test("iOS ui_inspection group includes wait_for_ui_stable", () => {
  const profile = buildCapabilityProfile("ios");
  const group = profile.groups.find((g) => g.groupName === "ui_inspection");
  assert.ok(group, "ui_inspection group should exist");
  assert.ok(group?.toolNames.includes("wait_for_ui_stable"), "ui_inspection should include wait_for_ui_stable");
});

test("Android and iOS capability profiles expose audit_ui_surface as full in ui_inspection", () => {
  for (const platform of ["android", "ios"] as const) {
    const profile = buildCapabilityProfile(platform);
    const tool = profile.toolCapabilities.find((t) => t.toolName === "audit_ui_surface");
    assert.ok(tool, `audit_ui_surface missing on ${platform}`);
    assert.equal(tool?.supportLevel, "full");
    const group = profile.groups.find((g) => g.groupName === "ui_inspection");
    assert.ok(group?.toolNames.includes("audit_ui_surface"), `ui_inspection missing audit_ui_surface on ${platform}`);
  }
});

test("capability profiles cover every supported platform including macOS", () => {
  for (const platform of SUPPORTED_PLATFORMS) {
    const profile = buildCapabilityProfile(platform);
    assert.equal(profile.platform, platform);
    assert.ok(profile.toolCapabilities.length > 0, `${platform} must declare tool capabilities`);
    assert.ok(profile.groups.length > 0, `${platform} must declare capability groups`);
  }

  const macosProfile = buildCapabilityProfile("macos");
  for (const tool of macosProfile.toolCapabilities) {
    if (tool.supportLevel === "conditional") {
      assert.match(
        tool.note,
        /native_macos execution backbone/,
        `${tool.toolName} must carry the macOS Phase 1 conditional caveat`,
      );
    }
    if (tool.supportLevel === "unsupported") {
      assert.match(
        tool.note,
        /Phase 2|not implemented/,
        `${tool.toolName} must be honestly marked unsupported`,
      );
    }
  }
  assert.equal(
    macosProfile.toolCapabilities.find((tool) => tool.toolName === "press_key")?.supportLevel,
    "conditional",
  );
});

test("Android and iOS capability profiles expose perform_gesture honestly in ui_actions", () => {
  const androidProfile = buildCapabilityProfile("android");
  const androidGesture = androidProfile.toolCapabilities.find((t) => t.toolName === "perform_gesture");
  assert.equal(androidGesture?.supportLevel, "partial");
  assert.ok(androidProfile.groups.find((g) => g.groupName === "ui_actions")?.toolNames.includes("perform_gesture"));

  const iosProfile = buildCapabilityProfile("ios");
  const iosGesture = iosProfile.toolCapabilities.find((t) => t.toolName === "perform_gesture");
  assert.equal(iosGesture?.supportLevel, "conditional");
  assert.ok(iosProfile.groups.find((g) => g.groupName === "ui_actions")?.toolNames.includes("perform_gesture"));
});
