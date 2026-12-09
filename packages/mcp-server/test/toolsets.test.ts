import assert from "node:assert/strict";
import test from "node:test";
import {
  CORE_TOOL_NAMES,
  MINIMAL_GATEWAY_TOOL_NAMES,
  REASON_CODES,
  TOOL_NAMES,
  TOOLSET_NAMES,
} from "@mobile-e2e-mcp/contracts";
import {
  buildToolListMetadata,
  buildToolsetDeniedResult,
  createServer,
  filterToolListByToolset,
  isToolEnabledInToolset,
  parseToolsetFlag,
  resolveMcpToolset,
} from "../src/index.ts";

test("CORE_TOOL_NAMES contains 21 unique registered tools from TOOL_NAMES", () => {
  const registeredTools = new Set<string>(createServer().listTools());
  const toolNameValues = new Set<string>(Object.values(TOOL_NAMES));

  assert.equal(CORE_TOOL_NAMES.length, 21);
  assert.equal(new Set(CORE_TOOL_NAMES).size, CORE_TOOL_NAMES.length);
  assert.equal(CORE_TOOL_NAMES.includes(TOOL_NAMES.recordScreen), true);
  for (const name of CORE_TOOL_NAMES) {
    assert.equal(registeredTools.has(name), true, `Expected registered tool: ${name}`);
    assert.equal(toolNameValues.has(name), true, `Expected canonical TOOL_NAMES entry: ${name}`);
  }
});

test("buildToolListMetadata filters core (21) vs full (69) and defaults to full", () => {
  const defaultTools = buildToolListMetadata();
  const fullTools = buildToolListMetadata(TOOLSET_NAMES.full);
  const coreTools = buildToolListMetadata(TOOLSET_NAMES.core);

  assert.equal(defaultTools.length, 69);
  assert.equal(fullTools.length, 69);
  assert.equal(coreTools.length, 21);
  assert.deepEqual(
    coreTools.map((tool) => tool.name).sort(),
    [...CORE_TOOL_NAMES].sort(),
  );
  assert.equal(
    filterToolListByToolset(fullTools, TOOLSET_NAMES.core).length,
    21,
  );

  const minimalTools = buildToolListMetadata(TOOLSET_NAMES.minimal);
  assert.equal(minimalTools.length, 6);
  assert.deepEqual(
    minimalTools.map((tool) => tool.name),
    [...MINIMAL_GATEWAY_TOOL_NAMES],
  );
});

test("resolveMcpToolset respects --toolset flag > MOBILE_E2E_TOOLSET env > default minimal", () => {
  const defaultRes = resolveMcpToolset([], {});
  assert.equal(defaultRes.toolset, TOOLSET_NAMES.minimal);
  assert.equal(defaultRes.source, "default");
  assert.equal(defaultRes.error, undefined);

  const envMinimal = resolveMcpToolset([], { MOBILE_E2E_TOOLSET: "minimal" });
  assert.equal(envMinimal.toolset, TOOLSET_NAMES.minimal);
  assert.equal(envMinimal.source, "env");
  assert.equal(envMinimal.error, undefined);

  const envFull = resolveMcpToolset([], { MOBILE_E2E_TOOLSET: "full" });
  assert.equal(envFull.toolset, TOOLSET_NAMES.full);
  assert.equal(envFull.source, "env");
  assert.equal(envFull.error, undefined);

  const flagOverridesEnv = resolveMcpToolset(
    ["--toolset", "core", "--other"],
    { MOBILE_E2E_TOOLSET: "full" },
  );
  assert.equal(flagOverridesEnv.toolset, TOOLSET_NAMES.core);
  assert.equal(flagOverridesEnv.source, "flag");
  assert.deepEqual(flagOverridesEnv.remainingArgs, ["--other"]);

  const equalsFlag = resolveMcpToolset(["--toolset=full"], {});
  assert.equal(equalsFlag.toolset, TOOLSET_NAMES.full);
  assert.equal(equalsFlag.source, "flag");
  assert.deepEqual(equalsFlag.remainingArgs, []);

  const invalidFlag = resolveMcpToolset(["--toolset", "lite"], {});
  assert.match(invalidFlag.error ?? "", /Invalid --toolset value "lite"/);

  const missingFlagValue = parseToolsetFlag(["--toolset"]);
  assert.match(missingFlagValue.error ?? "", /Missing value for --toolset/);

  const invalidEnv = resolveMcpToolset([], { MOBILE_E2E_TOOLSET: "lite" });
  assert.match(invalidEnv.error ?? "", /Invalid MOBILE_E2E_TOOLSET value "lite"/);
});

test("isToolEnabledInToolset and buildToolsetDeniedResult enforce toolset boundaries", () => {
  assert.equal(isToolEnabledInToolset(TOOL_NAMES.tapElement, TOOLSET_NAMES.core), true);
  assert.equal(isToolEnabledInToolset(TOOL_NAMES.collectDiagnostics, TOOLSET_NAMES.core), false);
  assert.equal(isToolEnabledInToolset(TOOL_NAMES.collectDiagnostics, TOOLSET_NAMES.full), true);
  assert.equal(isToolEnabledInToolset("device_session", TOOLSET_NAMES.minimal), true);
  assert.equal(isToolEnabledInToolset("advanced_capability", TOOLSET_NAMES.minimal), true);
  assert.equal(isToolEnabledInToolset(TOOL_NAMES.tapElement, TOOLSET_NAMES.minimal), false);
  assert.equal(isToolEnabledInToolset("device_session", TOOLSET_NAMES.core), false);

  const denied = buildToolsetDeniedResult(
    TOOL_NAMES.collectDiagnostics,
    TOOLSET_NAMES.core,
    "sess-123",
  );
  assert.equal(denied.status, "failed");
  assert.equal(denied.reasonCode, REASON_CODES.unsupportedOperation);
  assert.equal(denied.sessionId, "sess-123");
  assert.equal(denied.data.toolName, TOOL_NAMES.collectDiagnostics);
  assert.equal(denied.data.activeToolset, TOOLSET_NAMES.core);
  assert.equal(denied.data.requiredToolset, TOOLSET_NAMES.full);
  assert.match(denied.nextSuggestions[0] ?? "", /--toolset full/);

  const minimalDenied = buildToolsetDeniedResult(
    TOOL_NAMES.collectDiagnostics,
    TOOLSET_NAMES.minimal,
    "sess-456",
  );
  assert.equal(minimalDenied.status, "failed");
  assert.match(minimalDenied.nextSuggestions[0] ?? "", /advanced_capability/);
});
