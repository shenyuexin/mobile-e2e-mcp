import assert from "node:assert/strict";
import test from "node:test";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import {
  AXE_SAFE_DRAG_MAX_DURATION_MS,
  AXE_SAFE_DRAG_MIN_DURATION_MS,
  AXE_SAFE_DRAW_MAX_DURATION_MS,
  MAX_AXE_HID_KEY_SEQUENCE_LENGTH,
  appendAxeSelectedScreenArgs,
  buildAxeBatchClearFieldCommand,
  buildAxeBatchHidCommand,
  buildAxeClearFieldCommands,
  buildAxeEnhancedTypeCommand,
  buildAxeSelectedScreenArgs,
  clampAxeSafeGestureDuration,
  encodeAsciiToAxeHidCommands,
  encodeAsciiToAxeHidSteps,
  extractAxeCommandUdid,
  isAxeQuarantinedError,
  isAxeRejectedBeforeInputError,
  isAxeSelectedScreenEligibleCommand,
  isAxeSelectedScreenUnsupportedError,
  isTransientAxeInputStopped,
  markAxeSelectedScreenUnsupported,
  resetAxeSelectedScreenStateForTesting,
  resolveAxeSelectedScreen,
} from "../src/ios-axe-input.js";
import { resetExecuteRunnerForTesting, setExecuteRunnerForTesting } from "../src/runtime-shared.js";
import {
  tapWithMaestroTool,
  typeIntoElementWithMaestroTool,
  typeTextWithMaestroTool,
} from "../src/ui-action-tools.js";

const SIM_UDID = "11111111-1111-1111-1111-111111111111";
const SCREEN = {
  screenId: "3",
  screenUuid: "1EA78780-856D-4A99-984D-78C65553080C",
  width: 951,
  height: 669,
};

test.afterEach(() => {
  resetExecuteRunnerForTesting();
  resetAxeSelectedScreenStateForTesting();
  delete process.env.M2E_TEST_FAST_RETRY;
});

test("selected-screen eligibility checks AXe subcommands and enforces --focus-id for axe type", () => {
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "tap", "-x", "10", "-y", "20", "--udid", SIM_UDID]), true);
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "swipe", "--udid", SIM_UDID]), true);
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "drag", "--udid", SIM_UDID]), true);
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "draw", "--udid", SIM_UDID]), true);
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "gesture", "pinch", "--udid", SIM_UDID]), true);
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "batch", "--udid", SIM_UDID]), true);

  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "type", "hi", "--udid", SIM_UDID]), false);
  assert.equal(isAxeSelectedScreenEligibleCommand(["axe", "type", "hi", "--focus-id", "field.1", "--udid", SIM_UDID]), true);
  assert.equal(
    isAxeSelectedScreenEligibleCommand(["axe", "tap", "-x", "10", "-y", "20", "--input-mode", "selected", "--udid", SIM_UDID]),
    false,
  );
  assert.equal(isAxeSelectedScreenEligibleCommand(["xcrun", "simctl", "list"]), false);

  assert.deepEqual(
    appendAxeSelectedScreenArgs(["axe", "tap", "-x", "10", "-y", "20", "--udid", SIM_UDID], SCREEN),
    [
      "axe",
      "tap",
      "-x",
      "10",
      "-y",
      "20",
      "--udid",
      SIM_UDID,
      ...buildAxeSelectedScreenArgs(SCREEN),
    ],
  );
  assert.equal(extractAxeCommandUdid(["axe", "tap", `--udid=${SIM_UDID}`]), SIM_UDID);
});

test("resolveAxeSelectedScreen caches active screen metadata and respects env opt-out and unsupported latch", async () => {
  let nowMs = 1_000;
  let calls = 0;
  const fakeExec = async () => {
    calls += 1;
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        data: {
          result: {
            activeScreen: {
              id: 3,
              uuid: SCREEN.screenUuid,
              width: 951,
              height: 669,
            },
          },
        },
      }),
      stderr: "",
    };
  };

  const first = await resolveAxeSelectedScreen(SIM_UDID, "/repo", {
    execute: fakeExec,
    now: () => nowMs,
    env: {},
  });
  assert.deepEqual(first, SCREEN);
  assert.equal(calls, 1);

  nowMs += 5_000;
  const cached = await resolveAxeSelectedScreen(SIM_UDID, "/repo", {
    execute: fakeExec,
    now: () => nowMs,
    env: {},
  });
  assert.deepEqual(cached, SCREEN);
  assert.equal(calls, 1, "should reuse cached screen within 30s TTL");

  nowMs += 31_000;
  await resolveAxeSelectedScreen(SIM_UDID, "/repo", {
    execute: fakeExec,
    now: () => nowMs,
    env: {},
  });
  assert.equal(calls, 2, "should refresh after TTL expiry");

  const disabled = await resolveAxeSelectedScreen(SIM_UDID, "/repo", {
    execute: fakeExec,
    now: () => nowMs,
    env: { M2E_DISABLE_AXE_SELECTED_SCREEN: "1" },
  });
  assert.equal(disabled, undefined);

  markAxeSelectedScreenUnsupported();
  const unsupported = await resolveAxeSelectedScreen(SIM_UDID, "/repo", {
    execute: fakeExec,
    now: () => nowMs,
    env: {},
  });
  assert.equal(unsupported, undefined);
  assert.equal(
    isAxeSelectedScreenUnsupportedError("Error: Unknown option '--input-mode'"),
    true,
  );
});

test("transient AXe Input stopped classifier excludes quarantined and rejectedBeforeInput", () => {
  const cmd = ["axe", "tap", "-x", "10", "-y", "20", "--udid", SIM_UDID];
  assert.equal(isTransientAxeInputStopped(cmd, { exitCode: 1, stdout: "", stderr: "Error: Input stopped unexpectedly" }), true);
  assert.equal(isTransientAxeInputStopped(cmd, { exitCode: 1, stdout: "", stderr: "Input stopped (quarantined)" }), false);
  assert.equal(isTransientAxeInputStopped(cmd, { exitCode: 1, stdout: "", stderr: "Input stopped (rejectedBeforeInput)" }), false);
  assert.equal(isAxeQuarantinedError({ stderr: "quarantined" }), true);
  assert.equal(isAxeRejectedBeforeInputError({ stderr: "rejectedBeforeInput" }), true);
});

test("encodeAsciiToAxeHidSteps and encodeAsciiToAxeHidCommands encode ASCII cleanly and reject non-ASCII", () => {
  assert.equal(encodeAsciiToAxeHidSteps(""), null);
  assert.equal(encodeAsciiToAxeHidSteps("笔记"), null);

  const steps = encodeAsciiToAxeHidSteps("abC!");
  assert.deepEqual(steps, [
    { type: "sequence", keycodes: [4, 5] },
    { type: "combo", modifiers: [225], key: 6 },
    { type: "combo", modifiers: [225], key: 30 },
  ]);

  const commands = encodeAsciiToAxeHidCommands(SIM_UDID, "a B");
  assert.deepEqual(commands, [
    ["axe", "key-sequence", "--keycodes", "4,44", "--udid", SIM_UDID],
    ["axe", "key-combo", "--modifiers", "225", "--key", "5", "--udid", SIM_UDID],
  ]);

  assert.deepEqual(buildAxeClearFieldCommands(SIM_UDID), [
    ["axe", "key-combo", "--modifiers", "227", "--key", "4", "--udid", SIM_UDID],
    ["axe", "key", "42", "--udid", SIM_UDID],
  ]);

  assert.deepEqual(
    buildAxeEnhancedTypeCommand(SIM_UDID, "-neg", {
      layout: "us",
      focusId: "editor.1",
      selectedScreen: SCREEN,
    }),
    [
      "axe",
      "type",
      "---neg",
      "--layout",
      "us",
      "--input-mode",
      "selected",
      "--screen-id",
      "3",
      "--screen-uuid",
      SCREEN.screenUuid,
      "--focus-id",
      "editor.1",
      "--udid",
      SIM_UDID,
    ],
  );
});

test("tapWithMaestroTool and typeTextWithMaestroTool retry transient AXe Input stopped once", async () => {
  process.env.M2E_TEST_FAST_RETRY = "1";
  let tapCalls = 0;
  let typeCalls = 0;
  setExecuteRunnerForTesting(async (command) => {
    if (command[0] === "xcrun") {
      return { exitCode: 0, stdout: "simctl ok", stderr: "" };
    }
    if (command[0] === "axe" && command[1] === "tap") {
      tapCalls += 1;
      if (tapCalls === 1) {
        return { exitCode: 1, stdout: "", stderr: "Error: Input stopped" };
      }
      return { exitCode: 0, stdout: "ok", stderr: "" };
    }
    if (command[0] === "axe" && command[1] === "type") {
      typeCalls += 1;
      if (typeCalls === 1) {
        return { exitCode: 1, stdout: "", stderr: "Error: Input stopped" };
      }
      return { exitCode: 0, stdout: "ok", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  });

  const tapRes = await tapWithMaestroTool({
    sessionId: "tap-retry",
    platform: "ios",
    deviceId: SIM_UDID,
    x: 100,
    y: 200,
  });
  assert.equal(tapRes.status, "success");
  assert.equal(tapRes.attempts, 2);
  assert.equal(tapCalls, 2);

  const typeRes = await typeTextWithMaestroTool({
    sessionId: "type-retry",
    platform: "ios",
    deviceId: SIM_UDID,
    text: "hello",
  });
  assert.equal(typeRes.status, "success");
  assert.equal(typeRes.attempts, 2);
  assert.equal(typeCalls, 2);
});

test("typeIntoElementWithMaestroTool supports clearBeforeType and recovers from rejectedBeforeInput via HID keycodes", async () => {
  process.env.M2E_TEST_FAST_RETRY = "1";
  const recordedCommands: string[][] = [];
  let hidDelivered = false;

  setExecuteRunnerForTesting(async (command) => {
    recordedCommands.push(command);
    const joined = command.join(" ");
    if (joined.includes("defaults read -g AppleKeyboards")) {
      return { exitCode: 0, stdout: '(\n "en_US@sw=QWERTY;hw=Automatic"\n)\n', stderr: "" };
    }
    if (joined.includes("describe-ui")) {
      return {
        exitCode: 0,
        stdout: JSON.stringify([
          {
            type: "Application",
            frame: { x: 0, y: 0, width: 390, height: 844 },
            children: [
              {
                type: "TextArea",
                AXUniqueId: "pageObject.text.editor",
                AXValue: hidDelivered ? "Hi!" : "old",
                frame: { x: 20, y: 120, width: 300, height: 120 },
              },
            ],
          },
        ]),
        stderr: "",
      };
    }
    if (command[0] === "axe" && command[1] === "type") {
      return { exitCode: 1, stdout: "", stderr: "Error: rejectedBeforeInput for AXTextArea" };
    }
    if (command[0] === "axe" && (command[1] === "key-sequence" || command[1] === "key-combo" || command[1] === "key")) {
      if (command[1] === "key-combo" && command.includes("225")) {
        hidDelivered = true;
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return { exitCode: 0, stdout: "ok", stderr: "" };
  });

  const result = await typeIntoElementWithMaestroTool({
    sessionId: "ios-hid-fallback",
    platform: "ios",
    deviceId: SIM_UDID,
    resourceId: "pageObject.text.editor",
    value: "Hi!",
    clearBeforeType: true,
    focusSettleDelayMs: 0,
  });

  assert.equal(result.status, "success");
  assert.equal(result.reasonCode, REASON_CODES.ok);
  assert.equal(result.data.typingStrategy, "axe_hid_keycodes");
  assert.equal(result.data.fallbackUsed, true);
  assert.ok(
    result.data.commands.some((cmd) => cmd[1] === "key-combo" && cmd.includes("227") && cmd.includes("4")),
    "clearBeforeType should send Cmd+A",
  );
  assert.ok(
    result.data.commands.some((cmd) => cmd[1] === "key" && cmd.includes("42")),
    "clearBeforeType should send Backspace",
  );
  assert.ok(
    result.data.commands.some((cmd) => cmd[1] === "key-sequence"),
    "HID fallback should send key-sequence",
  );
});

test("tapWithMaestroTool retries transient AXe Input stopped up to 2 times and clampAxeSafeGestureDuration bounds delays", async () => {
  process.env.M2E_TEST_FAST_RETRY = "1";
  let tapCalls = 0;
  setExecuteRunnerForTesting(async (command) => {
    if (command[0] === "axe" && command[1] === "tap") {
      tapCalls += 1;
      if (tapCalls <= 2) {
        return { exitCode: 1, stdout: "", stderr: "Input stopped. Some input may have been sent" };
      }
      return { exitCode: 0, stdout: "ok", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  });

  const tapRes = await tapWithMaestroTool({
    sessionId: "tap-retry-2x",
    platform: "ios",
    deviceId: SIM_UDID,
    x: 42,
    y: 84,
  });
  assert.equal(tapRes.status, "success");
  assert.equal(tapRes.attempts, 3);
  assert.equal(tapCalls, 3);

  assert.equal(clampAxeSafeGestureDuration("drag", 650), AXE_SAFE_DRAG_MAX_DURATION_MS);
  assert.equal(clampAxeSafeGestureDuration("drag", 50), AXE_SAFE_DRAG_MIN_DURATION_MS);
  assert.equal(clampAxeSafeGestureDuration("draw", 600), AXE_SAFE_DRAW_MAX_DURATION_MS);
});

test("typeIntoElementWithMaestroTool supports preferHid=true directly via USB HID without calling axe type", async () => {
  process.env.M2E_TEST_FAST_RETRY = "1";
  const recordedCommands: string[][] = [];
  let hidDelivered = false;

  setExecuteRunnerForTesting(async (command) => {
    recordedCommands.push(command);
    const joined = command.join(" ");
    if (joined.includes("defaults read -g AppleKeyboards")) {
      return { exitCode: 0, stdout: '(\n "en_US@sw=QWERTY;hw=Automatic"\n)\n', stderr: "" };
    }
    if (joined.includes("describe-ui")) {
      return {
        exitCode: 0,
        stdout: JSON.stringify([
          {
            type: "Application",
            frame: { x: 0, y: 0, width: 390, height: 844 },
            children: [
              {
                type: "TextArea",
                AXUniqueId: "pageObject.text.editor",
                AXValue: hidDelivered ? "Ab" : "",
                frame: { x: 20, y: 120, width: 300, height: 120 },
              },
            ],
          },
        ]),
        stderr: "",
      };
    }
    if (command[0] === "axe" && command[1] === "type") {
      throw new Error("Should not call axe type when preferHid=true succeeds on ASCII input");
    }
    if (command[0] === "axe" && (command[1] === "key-combo" || command[1] === "key-sequence")) {
      hidDelivered = true;
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return { exitCode: 0, stdout: "ok", stderr: "" };
  });

  const result = await typeIntoElementWithMaestroTool({
    sessionId: "ios-prefer-hid",
    platform: "ios",
    deviceId: SIM_UDID,
    resourceId: "pageObject.text.editor",
    value: "Ab",
    preferHid: true,
    focusSettleDelayMs: 0,
  });

  assert.equal(result.status, "success");
  assert.equal(result.data.typingStrategy, "axe_hid_keycodes");
  assert.equal(Boolean(result.data.fallbackUsed), false);
  assert.equal(recordedCommands.some((cmd) => cmd[0] === "axe" && cmd[1] === "type"), false);
});

test("encodeAsciiToAxeHidSteps chunks long sequences at MAX_AXE_HID_KEY_SEQUENCE_LENGTH", () => {
  const text = "a".repeat(MAX_AXE_HID_KEY_SEQUENCE_LENGTH * 2 + 10);
  const steps = encodeAsciiToAxeHidSteps(text);
  assert.ok(steps);
  assert.equal(steps.length, 3);
  assert.equal(steps[0]?.type, "sequence");
  assert.equal(steps[0]?.type === "sequence" ? steps[0].keycodes.length : 0, MAX_AXE_HID_KEY_SEQUENCE_LENGTH);
  assert.equal(steps[1]?.type === "sequence" ? steps[1].keycodes.length : 0, MAX_AXE_HID_KEY_SEQUENCE_LENGTH);
  assert.equal(steps[2]?.type === "sequence" ? steps[2].keycodes.length : 0, 10);
});

test("buildAxeBatchHidCommand and buildAxeBatchClearFieldCommand coalesce HID steps and skip selected-screen injection", () => {
  const batchCmd = buildAxeBatchHidCommand(SIM_UDID, "a B");
  assert.deepEqual(batchCmd, [
    "axe",
    "batch",
    "--udid",
    SIM_UDID,
    "--step",
    "key-sequence --keycodes 4,44",
    "--step",
    "key-combo --modifiers 225 --key 5",
  ]);
  assert.equal(buildAxeBatchHidCommand(SIM_UDID, "笔记"), null);

  const clearBatch = buildAxeBatchClearFieldCommand(SIM_UDID);
  assert.deepEqual(clearBatch, [
    "axe",
    "batch",
    "--udid",
    SIM_UDID,
    "--step",
    "key-combo --modifiers 227 --key 4",
    "--step",
    "key 42",
  ]);

  assert.equal(isAxeSelectedScreenEligibleCommand(batchCmd), false);
  assert.equal(isAxeSelectedScreenEligibleCommand(clearBatch), false);
  assert.equal(
    isAxeSelectedScreenEligibleCommand(["axe", "batch", "--udid", SIM_UDID, "--step", "draw 10,10 20,20 --duration 0.2"]),
    true,
  );
});
