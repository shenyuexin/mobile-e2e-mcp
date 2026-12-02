import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  isToolAllowedByProfile,
  loadAccessPolicyConfig,
  requiredPolicyScopesForTool,
} from "@mobile-e2e-mcp/core";
import { createServer } from "../src/index.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("press_key is exposed as a first-class MCP tool", () => {
  const tools = createServer().listTools();
  assert.equal(tools.includes("press_key"), true);
});

test("press_key policy maps to type: read-only denies, interactive allows", async () => {
  assert.deepEqual(requiredPolicyScopesForTool("press_key"), ["type"]);
  const config = await loadAccessPolicyConfig(repoRoot);
  assert.equal(isToolAllowedByProfile(config.profiles["read-only"], "press_key"), false);
  assert.equal(isToolAllowedByProfile(config.profiles.interactive, "press_key"), true);
  assert.equal(isToolAllowedByProfile(config.profiles["sample-harness-default"], "press_key"), true);
  assert.equal(isToolAllowedByProfile(config.profiles["full-control"], "press_key"), true);
});

test(
  "doctor reports macOS TCC checks on Darwin hosts",
  { timeout: 120_000 },
  async (t) => {
    if (process.platform !== "darwin") {
      t.skip("macOS TCC checks require a Darwin host");
      return;
    }
    const result = await createServer().invoke("doctor", {});
    const names = result.data.checks.map((check: { name: string }) => check.name);
    assert.equal(names.includes("macos_ax_trust"), true);
    assert.equal(names.includes("macos_screen_capture_trust"), true);
  },
);
