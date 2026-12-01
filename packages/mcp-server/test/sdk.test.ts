import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_NAMES } from "@mobile-e2e-mcp/contracts";
import {
  buildPerfBaselineDocument,
  collectGitProvenance,
  compareIosRuntimeDesc,
  concatWipeVideos,
  createMobileE2EClient,
  evaluatePerfRatchet,
  exportMediaBundle,
  generateWipeComparisonVideo,
  loadPerfBaseline,
  matchesIosDeviceFamily,
  pollUntil,
  posixCksum,
  readPngDimensions,
  redactText,
  removeIosAppSandboxPath,
  resolveWorktreeSimulatorSlot,
  tapUntil,
  writePerfBaselineAtomic,
} from "../src/sdk.ts";

test("createMobileE2EClient wraps server invocation, wait helpers, and utility exports", async () => {
  const invoked: Array<{ tool: string; input: Record<string, unknown> }> = [];
  const fakeServer = {
    listTools: () => [{ name: TOOL_NAMES.doctor, description: "doc" }],
    invoke: async (tool: string, input: Record<string, unknown>) => {
      invoked.push({ tool, input });
      return {
        status: "success",
        reasonCode: "OK",
        sessionId: "sdk-sess",
        durationMs: 1,
        attempts: 1,
        artifacts: [],
        data: { checks: [], devices: { android: [], ios: [] }, guidance: [] },
        nextSuggestions: [],
      };
    },
  } as never;

  const client = createMobileE2EClient({ server: fakeServer });
  assert.equal(client.listTools().length, 1);
  const doc = await client.doctor({ includeUnavailable: true });
  assert.equal(doc.status, "success");
  await client.tap({ sessionId: "sdk-sess", platform: "ios", x: 10, y: 20, dryRun: true });
  await client.waitForVisible({ sessionId: "sdk-sess", platform: "ios", resourceId: "btn.open" });
  await client.waitForGone({ sessionId: "sdk-sess", platform: "ios", resourceId: "spinner" });
  assert.deepEqual(
    invoked.map((i) => i.tool),
    [TOOL_NAMES.doctor, TOOL_NAMES.tap, TOOL_NAMES.waitForUi, TOOL_NAMES.waitForUi],
  );
  assert.equal(invoked[2]?.input.waitUntil, "visible");
  assert.equal(invoked[3]?.input.waitUntil, "gone");

  let polls = 0;
  const waited = await pollUntil(
    async () => {
      polls += 1;
      return polls >= 2 ? "ready" : false;
    },
    { timeoutMs: 500, intervalMs: 1, label: "ready-state" },
  );
  assert.equal(waited, "ready");

  let taps = 0;
  const tapLoop = await tapUntil({
    tap: async () => {
      taps += 1;
    },
    check: async () => (taps >= 2 ? { done: true } : null),
    maxAttempts: 3,
    retryDelayMs: 1,
    label: "confirm-tap",
  });
  assert.equal(tapLoop.attempts, 2);
  assert.deepEqual(tapLoop.value, { done: true });

  assert.equal(
    redactText("mail me at a@b.co", { enabled: true }),
    "mail me at [REDACTED:EMAIL]",
  );
  assert.equal(typeof collectGitProvenance(process.cwd()).worktreeSlug, "string");
  assert.equal(typeof buildPerfBaselineDocument, "function");
  assert.equal(typeof evaluatePerfRatchet, "function");
  assert.equal(typeof loadPerfBaseline, "function");
  assert.equal(typeof writePerfBaselineAtomic, "function");
  assert.equal(typeof compareIosRuntimeDesc, "function");
  assert.equal(typeof matchesIosDeviceFamily, "function");
  assert.equal(typeof posixCksum, "function");
  assert.equal(typeof removeIosAppSandboxPath, "function");
  assert.equal(typeof resolveWorktreeSimulatorSlot, "function");
  assert.equal(typeof exportMediaBundle, "function");
  assert.equal(typeof generateWipeComparisonVideo, "function");
  assert.equal(typeof concatWipeVideos, "function");
  assert.equal(typeof readPngDimensions, "function");
  await client.close();
});
