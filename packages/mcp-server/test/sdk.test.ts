import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_NAMES } from "@mobile-e2e-mcp/contracts";
import {
  buildPerfBaselineDocument,
  clampAxeSafeGestureDuration,
  collectGitProvenance,
  compareIosRuntimeDesc,
  concatWipeVideos,
  createMobileE2EClient,
  encodeAsciiToAxeHidSteps,
  evaluatePerfRatchet,
  exportMediaBundle,
  findVisibleIosSoftwareKeyboard,
  generateWipeComparisonVideo,
  getScopedWorkDir,
  loadPerfBaseline,
  matchesIosDeviceFamily,
  pollUntil,
  posixCksum,
  readPngDimensions,
  redactText,
  removeIosAppSandboxPath,
  resolveChromeIgnoreRects,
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
  assert.equal(typeof clampAxeSafeGestureDuration, "function");
  assert.equal(typeof encodeAsciiToAxeHidSteps, "function");
  assert.equal(typeof findVisibleIosSoftwareKeyboard, "function");
  assert.equal(typeof resolveChromeIgnoreRects, "function");
  await client.close();
});

test("createMobileE2EClient isolates per-client workDir via AsyncLocalStorage without mutating process.env", async () => {
  const prevWorkDir = process.env.M2E_WORK_DIR;
  delete process.env.M2E_WORK_DIR;
  const observedWorkDirs: Record<string, string | undefined> = {};
  const makeFakeServer = (tag: string, delayMs: number) =>
    ({
      listTools: () => [],
      invoke: async () => {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        observedWorkDirs[tag] = getScopedWorkDir();
        return {
          status: "success",
          reasonCode: "OK",
          sessionId: tag,
          durationMs: 1,
          attempts: 1,
          artifacts: [],
          data: {},
          nextSuggestions: [],
        };
      },
    }) as never;

  const clientA = createMobileE2EClient({ server: makeFakeServer("A", 15), workDir: "/tmp/m2e-scope-a" });
  const clientB = createMobileE2EClient({ server: makeFakeServer("B", 5), workDir: "/tmp/m2e-scope-b" });

  await Promise.all([
    clientA.tap({ sessionId: "s-a", platform: "ios", x: 1, y: 2, dryRun: true }),
    clientB.tap({ sessionId: "s-b", platform: "ios", x: 3, y: 4, dryRun: true }),
  ]);

  assert.equal(observedWorkDirs.A, "/tmp/m2e-scope-a");
  assert.equal(observedWorkDirs.B, "/tmp/m2e-scope-b");
  assert.equal(process.env.M2E_WORK_DIR, undefined);

  await clientA.close();
  // Closing clientA while clientB is still open must leave clientB functional.
  await clientB.tap({ sessionId: "s-b2", platform: "ios", x: 5, y: 6, dryRun: true });
  assert.equal(observedWorkDirs.B, "/tmp/m2e-scope-b");
  await clientB.close();

  if (prevWorkDir !== undefined) {
    process.env.M2E_WORK_DIR = prevWorkDir;
  }
});
